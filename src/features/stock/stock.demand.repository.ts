import type { DbClient } from '../../db/client.js';
import { PROJECT_DEMAND_TYPES } from './stock.demand.schema.js';

/** One requirement line, with the vendor's matching item. Stock is read separately. */
export type DemandLineRow = {
  projectId: string;
  lineId: string;
  position: number;
  materialKind: 'component' | 'pcb' | 'enclosure';
  mpn: string;
  manufacturer: string | null;
  description: string | null;
  designators: string | null;
  perUnitQty: number;
  buildQuantity: number;
  materialId: string | null;
  materialCode: string | null;
  materialName: string | null;
  matchedByCatalog: boolean | null;
};

export type DemandProjectRow = {
  projectId: string;
  projectType: string;
  name: string;
  customerName: string;
  rfqStatus: string;
  sharedAt: Date;
  buildQuantity: number;
};

/** An assembly's latest BOM file, as stored: the edited rows if any, else the raw parse. */
export type AssemblyBomRow = {
  projectId: string;
  bomFileId: string;
  /** `updated_bom` (normalised keys) when the customer edited it, else `extracted_bom`. */
  rows: unknown;
  isEdited: boolean;
  buildQuantity: number;
};

/** The vendor's best item for one normalised MPN. */
export type MpnMatchRow = {
  mpnKey: string;
  materialId: string;
  materialCode: string;
  materialName: string;
  matchedByCatalog: boolean;
};

/*
 * How many units a project's requirement is built for. A column on sourcing and box build; on
 * assembly it lives in the configuration jsonb, and is only trusted when it is a plain integer
 * (a hand-edited string would otherwise fail the whole query on the cast).
 */
const BUILD_QUANTITY = `coalesce(
  cp.boards_count,
  bp.boards_count,
  CASE WHEN ap.assembly_configuration->>'boardsCount' ~ '^[0-9]+$'
       THEN (ap.assembly_configuration->>'boardsCount')::int END,
  1)`;

/*
 * The one place a project TYPE matters: its name and how many units its requirement is built
 * for live on its own detail table. Every other query here only sees `project_id`.
 */
/*
 * THE SHARE, IN EVERY QUERY THAT READS A CUSTOMER'S PROJECT.
 *
 * Every read here crosses tenants: the vendor looks at a project another org owns. The service
 * checks the RFQ share before it asks, but the queries do not rely on that: each one also requires
 * an `rfq_recipients` row naming the vendor, so a caller that forgot the gate would read nothing
 * rather than another customer's BOM. `$projectCol` and `$vendorParam` are fixed SQL, never input.
 */
const sharedWithVendor = (projectCol: string, vendorParam: string) =>
  `EXISTS (SELECT 1 FROM rfq_recipients rs
            WHERE rs.project_id = ${projectCol} AND rs.vendor_org_id = ${vendorParam})`;

const PROJECT_FIELDS = `
  coalesce(cp.name, ap.name, fp.name, bp.project_name, 'Project') AS "name",
  ${BUILD_QUANTITY}                                             AS "buildQuantity"`;
const PROJECT_JOINS = `
  LEFT JOIN sourcing_projects cp ON cp.id = p.id
  LEFT JOIN assembly_projects ap ON ap.id = p.id
  LEFT JOIN fab_projects      fp ON fp.id = p.id
  LEFT JOIN boxbuild_projects bp ON bp.id = p.id`;

/**
 * The DEMAND side of stock demand: which projects a vendor was shared, and what each requires.
 *
 * Deliberately holds no stock query. What an item holds is read through the stock repository's
 * `sumShippableByMaterial`, which keeps that repository the only code touching stock tables.
 */
export const createStockDemandRepository = (db: DbClient) => ({
  /** A project of a type that has a requirement source, or undefined. */
  findProject: async (
    projectId: string,
    vendorOrgId: string,
  ): Promise<
    | { projectId: string; projectType: string; name: string; buildQuantity: number }
    | undefined
  > => {
    const rows = await db.query<{
      projectId: string;
      projectType: string;
      name: string;
      buildQuantity: number;
    }>(
      `SELECT p.id AS "projectId", p.type::text AS "projectType", ${PROJECT_FIELDS}
         FROM projects p
         ${PROJECT_JOINS}
        WHERE p.id = $1 AND p.type::text = ANY($2::text[])
          AND ${sharedWithVendor('p.id', '$3')}`,
      [projectId, [...PROJECT_DEMAND_TYPES], vendorOrgId],
    );
    return rows[0];
  },

  /**
   * Every project shared with this vendor whose type has a requirement source, with the customer
   * that owns it. The share is the scope: a project reaches this list only through an
   * `rfq_recipients` row naming this org, the same gate the per-project read applies.
   */
  listSharedProjects: async (
    vendorOrgId: string,
    statuses: string[] | null,
  ): Promise<DemandProjectRow[]> =>
    db.query<DemandProjectRow>(
      `SELECT r.project_id     AS "projectId",
              p.type::text     AS "projectType",
              ${PROJECT_FIELDS},
              o.name           AS "customerName",
              r.status::text   AS "rfqStatus",
              r.created_at     AS "sharedAt"
         FROM rfq_recipients r
         JOIN projects      p ON p.id = r.project_id
         JOIN organizations o ON o.id = p.org_id
         ${PROJECT_JOINS}
        WHERE r.vendor_org_id = $1
          AND p.type::text = ANY($2::text[])
          AND ($3::text[] IS NULL OR r.status::text = ANY($3::text[]))
        ORDER BY r.created_at DESC, r.project_id`,
      [vendorOrgId, [...PROJECT_DEMAND_TYPES], statuses],
    ),

  /**
   * COMPONENT SOURCING: every BOM line of the given projects, each with the VENDOR's best-matching
   * item of the same kind. Only sourcing projects have their lines as table rows (other types
   * are read by their own methods below), so the JOIN on `sourcing_projects` is the type filter.
   *
   * The per-board quantity times the board count is the order quantity the quote grid prices,
   * so the shortage and the quote agree.
   *
   * MATCHING. Only items of the line's own kind. A line matches an item pointing at the same
   * catalog part, or whose MPN equals the line's after `normalizeMpn` (trim + lowercase). A
   * catalog match wins a tie: two rows naming one catalog part are the same part by definition,
   * where an MPN string can collide across makers.
   */
  listSourcingLines: async (
    projectIds: string[],
    vendorOrgId: string,
  ): Promise<DemandLineRow[]> => {
    if (projectIds.length === 0) return [];
    return db.query<DemandLineRow>(
      `WITH requirement AS (
         -- component_sourcing: the customer's BOM, per board, times the board count.
         SELECT b.id, b.project_id, b.position, 'component'::text AS material_kind,
                b.component_id, b.quantity AS per_unit, b.designator_hint,
                coalesce(c.mpn, b.raw_mpn)                    AS mpn,
                coalesce(c.manufacturer, b.manufacturer_hint)  AS manufacturer,
                coalesce(c.description, b.description_hint)    AS description,
                coalesce(cp.boards_count, 1)                   AS build_qty
           FROM bom_line_items b
           JOIN sourcing_projects cp ON cp.id = b.project_id
           LEFT JOIN components c ON c.id = b.component_id
          WHERE b.project_id = ANY($1::uuid[])
            AND ${sharedWithVendor('b.project_id', '$2')}
       )
       SELECT l.project_id      AS "projectId",
              l.id              AS "lineId",
              l.position,
              l.material_kind   AS "materialKind",
              l.mpn,
              l.manufacturer,
              l.description,
              l.designator_hint AS "designators",
              l.per_unit        AS "perUnitQty",
              l.build_qty       AS "buildQuantity",
              m.id              AS "materialId",
              m.material_code   AS "materialCode",
              m.name            AS "materialName",
              m.by_catalog      AS "matchedByCatalog"
         FROM requirement l
         LEFT JOIN LATERAL (
           SELECT mat.id, mat.material_code, mat.name,
                  (l.component_id IS NOT NULL AND mat.component_id = l.component_id) AS by_catalog
             FROM materials mat
            WHERE mat.org_id = $2
              AND mat.item_type::text = l.material_kind
              AND (
                (l.component_id IS NOT NULL AND mat.component_id = l.component_id)
                OR lower(trim(mat.specs->>'mpn')) = lower(trim(l.mpn))
              )
            ORDER BY by_catalog DESC, mat.created_at ASC
            LIMIT 1
         ) m ON true
        ORDER BY l.project_id, l.position, l.id`,
      [projectIds, vendorOrgId],
    );
  },

  /**
   * PCB ASSEMBLY: the latest BOM file of each given assembly project, with its board count.
   *
   * An assembly's BOM is an uploaded file parsed into jsonb, not table rows, so the lines are
   * read out of it in the service (the header keys need the BOM parser's own classification).
   * Nothing in the project spec names a particular file, so the most recent upload is taken as
   * the current one: a re-upload supersedes, and summing every file would count a duplicate
   * upload twice.
   */
  listAssemblyBoms: async (
    projectIds: string[],
    vendorOrgId: string,
  ): Promise<AssemblyBomRow[]> => {
    if (projectIds.length === 0) return [];
    return db.query<AssemblyBomRow>(
      `SELECT DISTINCT ON (f.project_id)
              f.project_id                          AS "projectId",
              f.id                                  AS "bomFileId",
              coalesce(f.updated_bom, f.extracted_bom) AS "rows",
              (f.updated_bom IS NOT NULL)           AS "isEdited",
              CASE WHEN ap.assembly_configuration->>'boardsCount' ~ '^[0-9]+$'
                   THEN (ap.assembly_configuration->>'boardsCount')::int
                   ELSE 1 END                       AS "buildQuantity"
         FROM bom_files f
         JOIN assembly_projects ap ON ap.id = f.project_id
        WHERE f.project_id = ANY($1::uuid[])
          AND ${sharedWithVendor('f.project_id', '$2')}
        ORDER BY f.project_id, f.created_at DESC, f.id DESC`,
      [projectIds, vendorOrgId],
    );
  },

  /**
   * The vendor's best component item for each normalised MPN, for lines that are not table rows
   * and so cannot be matched in the same query that reads them.
   *
   * Same rule as `listSourcingLines`: the catalog part the MPN resolves to (by `components.mpn_key`)
   * wins over a bare MPN string match. An MPN with no item is simply absent from the result.
   */
  matchComponentsByMpn: async (
    vendorOrgId: string,
    mpnKeys: string[],
  ): Promise<MpnMatchRow[]> => {
    if (mpnKeys.length === 0) return [];
    return db.query<MpnMatchRow>(
      `SELECT DISTINCT ON (k.key)
              k.key            AS "mpnKey",
              m.id             AS "materialId",
              m.material_code  AS "materialCode",
              m.name           AS "materialName",
              (c.id IS NOT NULL AND m.component_id = c.id) AS "matchedByCatalog"
         FROM unnest($2::text[]) AS k(key)
         LEFT JOIN components c ON c.mpn_key = k.key
         JOIN materials m
           ON m.org_id = $1
          AND m.item_type = 'component'
          AND (lower(trim(m.specs->>'mpn')) = k.key
               OR (c.id IS NOT NULL AND m.component_id = c.id))
        ORDER BY k.key, (c.id IS NOT NULL AND m.component_id = c.id) DESC, m.created_at ASC`,
      [vendorOrgId, mpnKeys],
    );
  },
});

export type StockDemandRepository = ReturnType<typeof createStockDemandRepository>;
