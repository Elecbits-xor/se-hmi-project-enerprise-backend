import {
  and,
  asc,
  desc,
  eq,
  exists,
  inArray,
  or,
  sql,
  type Column,
  type SQL,
} from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { bomFiles } from '../../db/schema/bom.js';
import { components } from '../../db/schema/components.js';
import { organizations } from '../../db/schema/identity.js';
import { materials } from '../../db/schema/inventory.js';
import {
  assemblyProjects,
  boxbuildProjects,
  fabProjects,
  projects,
  sourcingProjects,
} from '../../db/schema/projects.js';
import { bomLineItems } from '../../db/schema/quotes.js';
import { rfqRecipients } from '../../db/schema/rfq.js';
import type { RfqRecipientStatus } from '../../shared/constants/constants.js';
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
 * How many units an assembly's requirement is built for. It lives in the configuration jsonb, and
 * is only trusted when it is a plain integer (a hand-edited string would otherwise fail the whole
 * query on the cast). NULL when it is not, so each caller picks its own fallback.
 */
const ASSEMBLY_BOARDS_COUNT = sql<number | null>`CASE
  WHEN ${assemblyProjects.assemblyConfiguration}->>'boardsCount' ~ '^[0-9]+$'
  THEN (${assemblyProjects.assemblyConfiguration}->>'boardsCount')::int END`;

/*
 * The one place a project TYPE matters: its name and how many units its requirement is built
 * for live on its own detail table. Every other query here only sees `project_id`. Both fields
 * need the four detail tables LEFT joined onto `projects`.
 */
const PROJECT_FIELDS = {
  name: sql<string>`coalesce(${sourcingProjects.name}, ${assemblyProjects.name},
    ${fabProjects.name}, ${boxbuildProjects.projectName}, 'Project')`,
  buildQuantity: sql<number>`coalesce(${sourcingProjects.boardsCount},
    ${boxbuildProjects.boardsCount}, ${ASSEMBLY_BOARDS_COUNT}, 1)`,
};

/**
 * The DEMAND side of stock demand: which projects a vendor was shared, and what each requires.
 *
 * Deliberately holds no stock query. What an item holds is read through the stock repository's
 * `sumShippableByMaterial`, which keeps that repository the only code touching stock tables.
 */
export const createStockDemandRepository = (db: DbClient) => {
  /*
   * THE SHARE, IN EVERY QUERY THAT READS A CUSTOMER'S PROJECT.
   *
   * Every read here crosses tenants: the vendor looks at a project another org owns. The service
   * checks the RFQ share before it asks, but the queries do not rely on that: each one also
   * requires an `rfq_recipients` row naming the vendor, so a caller that forgot the gate would read
   * nothing rather than another customer's BOM.
   */
  const sharedWithVendor = (projectId: Column | SQL, vendorOrgId: string) =>
    exists(
      db.orm
        .select({ one: sql`1` })
        .from(rfqRecipients)
        .where(
          and(
            eq(rfqRecipients.projectId, projectId),
            eq(rfqRecipients.vendorOrgId, vendorOrgId),
          ),
        ),
    );

  return {
    /** A project of a type that has a requirement source, or undefined. */
    findProject: async (
      projectId: string,
      vendorOrgId: string,
    ): Promise<
      | { projectId: string; projectType: string; name: string; buildQuantity: number }
      | undefined
    > => {
      const rows = await db.orm
        .select({ projectId: projects.id, projectType: projects.type, ...PROJECT_FIELDS })
        .from(projects)
        .leftJoin(sourcingProjects, eq(sourcingProjects.id, projects.id))
        .leftJoin(assemblyProjects, eq(assemblyProjects.id, projects.id))
        .leftJoin(fabProjects, eq(fabProjects.id, projects.id))
        .leftJoin(boxbuildProjects, eq(boxbuildProjects.id, projects.id))
        .where(
          and(
            eq(projects.id, projectId),
            inArray(projects.type, [...PROJECT_DEMAND_TYPES]),
            sharedWithVendor(projects.id, vendorOrgId),
          ),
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
      statuses: RfqRecipientStatus[] | null,
    ): Promise<DemandProjectRow[]> =>
      db.orm
        .select({
          projectId: rfqRecipients.projectId,
          projectType: projects.type,
          ...PROJECT_FIELDS,
          customerName: organizations.name,
          rfqStatus: rfqRecipients.status,
          sharedAt: rfqRecipients.createdAt,
        })
        .from(rfqRecipients)
        .innerJoin(projects, eq(projects.id, rfqRecipients.projectId))
        .innerJoin(organizations, eq(organizations.id, projects.orgId))
        .leftJoin(sourcingProjects, eq(sourcingProjects.id, projects.id))
        .leftJoin(assemblyProjects, eq(assemblyProjects.id, projects.id))
        .leftJoin(fabProjects, eq(fabProjects.id, projects.id))
        .leftJoin(boxbuildProjects, eq(boxbuildProjects.id, projects.id))
        .where(
          and(
            eq(rfqRecipients.vendorOrgId, vendorOrgId),
            inArray(projects.type, [...PROJECT_DEMAND_TYPES]),
            statuses ? inArray(rfqRecipients.status, statuses) : undefined,
          ),
        )
        .orderBy(desc(rfqRecipients.createdAt), rfqRecipients.projectId),

    /**
     * COMPONENT SOURCING: every BOM line of the given projects, each with the VENDOR's
     * best-matching item of the same kind. Only sourcing projects have their lines as table rows
     * (other types are read by their own methods below), so the JOIN on `sourcing_projects` is the
     * type filter.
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

      /*
       * component_sourcing: the customer's BOM, per board, times the board count.
       *
       * The `line_` aliases are load-bearing. Drizzle writes a CTE column into the lateral match
       * below UNQUALIFIED, and that subquery reads only `materials`, so a bare `component_id`
       * resolves to the MATERIAL's column, not the line's — `by_catalog` then compared an item
       * with itself. A name `materials` does not have can only resolve to the line.
       */
      const requirement = db.orm.$with('requirement').as(
        db.orm
          .select({
            id: bomLineItems.id,
            // The JOIN on `sourcing_projects` guarantees a project, which the column cannot say.
            projectId: sql<string>`${bomLineItems.projectId}`.as('project_id'),
            position: bomLineItems.position,
            materialKind: sql<'component'>`'component'::text`.as('line_material_kind'),
            componentId: sql<string | null>`${bomLineItems.componentId}`.as(
              'line_component_id',
            ),
            perUnit: bomLineItems.quantity,
            designatorHint: bomLineItems.designatorHint,
            mpn: sql<string>`coalesce(${components.mpn}, ${bomLineItems.rawMpn})`.as(
              'line_mpn',
            ),
            manufacturer: sql<
              string | null
            >`coalesce(${components.manufacturer}, ${bomLineItems.manufacturerHint})`.as(
              'manufacturer',
            ),
            description: sql<
              string | null
            >`coalesce(${components.description}, ${bomLineItems.descriptionHint})`.as(
              'description',
            ),
            buildQty: sql<number>`coalesce(${sourcingProjects.boardsCount}, 1)`.as(
              'build_qty',
            ),
          })
          .from(bomLineItems)
          .innerJoin(sourcingProjects, eq(sourcingProjects.id, bomLineItems.projectId))
          .leftJoin(components, eq(components.id, bomLineItems.componentId))
          .where(
            and(
              inArray(bomLineItems.projectId, projectIds),
              sharedWithVendor(bomLineItems.projectId, vendorOrgId),
            ),
          ),
      );

      // The vendor's single best item for one line: the catalog match first, then the oldest.
      const byCatalog = sql<boolean>`(${requirement.componentId} IS NOT NULL
        AND ${materials.componentId} = ${requirement.componentId})`;
      const match = db.orm
        .select({
          id: materials.id,
          materialCode: materials.materialCode,
          name: materials.name,
          byCatalog: byCatalog.as('by_catalog'),
        })
        .from(materials)
        .where(
          and(
            eq(materials.orgId, vendorOrgId),
            sql`${materials.itemType}::text = ${requirement.materialKind}`,
            or(
              byCatalog,
              sql`lower(trim(${materials.specs}->>'mpn')) = lower(trim(${requirement.mpn}))`,
            ),
          ),
        )
        .orderBy(desc(byCatalog), asc(materials.createdAt))
        .limit(1)
        .as('m');

      return db.orm
        .with(requirement)
        .select({
          projectId: requirement.projectId,
          lineId: requirement.id,
          position: requirement.position,
          materialKind: requirement.materialKind,
          mpn: requirement.mpn,
          manufacturer: requirement.manufacturer,
          description: requirement.description,
          designators: requirement.designatorHint,
          perUnitQty: requirement.perUnit,
          buildQuantity: requirement.buildQty,
          materialId: match.id,
          materialCode: match.materialCode,
          materialName: match.name,
          matchedByCatalog: match.byCatalog,
        })
        .from(requirement)
        .leftJoinLateral(match, sql`true`)
        .orderBy(requirement.projectId, requirement.position, requirement.id);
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
      return db.orm
        .selectDistinctOn([bomFiles.projectId], {
          // The JOIN on `assembly_projects` guarantees a project, which the column cannot say.
          projectId: assemblyProjects.id,
          bomFileId: bomFiles.id,
          rows: sql<unknown>`coalesce(${bomFiles.updatedBom}, ${bomFiles.extractedBom})`,
          isEdited: sql<boolean>`(${bomFiles.updatedBom} IS NOT NULL)`,
          buildQuantity: sql<number>`coalesce(${ASSEMBLY_BOARDS_COUNT}, 1)`,
        })
        .from(bomFiles)
        .innerJoin(assemblyProjects, eq(assemblyProjects.id, bomFiles.projectId))
        .where(
          and(
            inArray(bomFiles.projectId, projectIds),
            sharedWithVendor(bomFiles.projectId, vendorOrgId),
          ),
        )
        .orderBy(bomFiles.projectId, desc(bomFiles.createdAt), desc(bomFiles.id));
    },

    /**
     * The vendor's best component item for each normalised MPN, for lines that are not table rows
     * and so cannot be matched in the same query that reads them.
     *
     * Same rule as `listSourcingLines`: the catalog part the MPN resolves to (by
     * `components.mpn_key`) wins over a bare MPN string match. An MPN with no item is simply
     * absent from the result.
     */
    matchComponentsByMpn: async (
      vendorOrgId: string,
      mpnKeys: string[],
    ): Promise<MpnMatchRow[]> => {
      if (mpnKeys.length === 0) return [];
      // One row per requested key. `sql.param` binds the whole list as ONE array parameter; a
      // bare array in a `sql` template would expand into a comma list `unnest` cannot take.
      const keys = sql`unnest(${sql.param(mpnKeys)}::text[]) AS k(key)`;
      const mpnKey = sql<string>`k.key`;
      const byCatalog = sql<boolean>`(${components.id} IS NOT NULL
        AND ${materials.componentId} = ${components.id})`;
      return db.orm
        .selectDistinctOn([mpnKey], {
          mpnKey,
          materialId: materials.id,
          materialCode: materials.materialCode,
          materialName: materials.name,
          matchedByCatalog: byCatalog,
        })
        .from(keys)
        .leftJoin(components, eq(components.mpnKey, mpnKey))
        .innerJoin(
          materials,
          and(
            eq(materials.orgId, vendorOrgId),
            eq(materials.itemType, 'component'),
            or(sql`lower(trim(${materials.specs}->>'mpn')) = ${mpnKey}`, byCatalog),
          ),
        )
        .orderBy(mpnKey, desc(byCatalog), asc(materials.createdAt));
    },
  };
};

export type StockDemandRepository = ReturnType<typeof createStockDemandRepository>;
