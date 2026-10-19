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
import { alias } from 'drizzle-orm/pg-core';
import type { DbClient } from '../../db/client.js';
import { bomFiles } from '../../db/schema/bom.js';
import { components } from '../../db/schema/components.js';
import { documents } from '../../db/schema/documents.js';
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
import type {
  MaterialItemType,
  RfqRecipientStatus,
} from '../../shared/constants/constants.js';
import { PROJECT_DEMAND_TYPES, type DemandMatchedBy } from './stock.demand.schema.js';

/**
 * Whose project is read, and so whose stock it is held against.
 *
 *   shared  a project another org sent this vendor as an RFQ; held against the vendor's stock
 *   owned   the org's own project; held against its own stock
 *
 * Every query below takes the scope rather than a bare org id, so the access rule travels with
 * the read instead of being a check the caller may forget.
 */
export type DemandScope =
  | { kind: 'shared'; vendorOrgId: string }
  | { kind: 'owned'; orgId: string };

/** The org whose shelf the requirement is held against: the vendor's, or the owner's own. */
export const stockOrgOf = (scope: DemandScope): string =>
  scope.kind === 'shared' ? scope.vendorOrgId : scope.orgId;

/** One requirement line, with the matching item in the stock org. Stock is read separately. */
export type DemandLineRow = {
  projectId: string;
  lineId: string;
  position: number;
  materialKind: MaterialItemType;
  mpn: string;
  manufacturer: string | null;
  description: string | null;
  designators: string | null;
  perUnitQty: number;
  buildQuantity: number;
  materialId: string | null;
  materialCode: string | null;
  materialName: string | null;
  matchedBy: DemandMatchedBy | null;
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

/**
 * One BOM file's rows, ready to be read as requirement lines: an assembly's stored parse, or a
 * box build attachment parsed on read. The rows are keyed by the file's own headers or, for an
 * assembly BOM the customer edited, by the normalised keys; the line mapper classifies either.
 */
export type BomFileRows = {
  projectId: string;
  bomFileId: string;
  rows: unknown;
  buildQuantity: number;
};

/** A fab order: one board, built `pcbQuantity` times. */
export type FabBoardRow = {
  projectId: string;
  name: string;
  baseMaterial: string;
  pcbQuantity: number;
  pcbSpecification: unknown;
};

/** A box build's BOM pairs as saved on the project, with how many units it builds. */
export type BoxBuildBomSetsRow = {
  projectId: string;
  orgId: string;
  totalUnits: number;
  bomSets: unknown;
};

/** A stored file a box build names, for reading its bytes back. */
export type BomDocumentRow = {
  id: string;
  orgId: string;
  filename: string;
  filekey: string;
};

/** The stock org's PCB item whose name matches a board's, normalised to lower case. */
export type PcbMatchRow = {
  nameKey: string;
  materialId: string;
  materialCode: string;
  materialName: string;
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
  // A box build's `boards_count` is how many DIFFERENT boards the product has; the units it
  // builds are `total_units`, which is what its BOM quantities are multiplied by.
  buildQuantity: sql<number>`coalesce(${sourcingProjects.boardsCount},
    ${boxbuildProjects.totalUnits}, ${fabProjects.pcbQuantity}, ${ASSEMBLY_BOARDS_COUNT}, 1)`,
};

// The owner check reads `projects` inside queries that may already have it in FROM; an alias
// keeps the inner reference from resolving against the outer row.
const ownerProject = alias(projects, 'owner_project');

/**
 * The DEMAND side of stock demand: which projects a caller may read, and what each requires.
 *
 * Deliberately holds no stock query. What an item holds is read through the stock repository's
 * `sumShippableByMaterial`, which keeps that repository the only code touching stock tables.
 */
export const createStockDemandRepository = (db: DbClient) => {
  /*
   * THE ACCESS RULE, IN EVERY QUERY THAT READS A PROJECT.
   *
   * A shared read crosses tenants: the vendor looks at a project another org owns. The service
   * checks the RFQ share before it asks, but the queries do not rely on that: each one also
   * requires an `rfq_recipients` row naming the vendor, so a caller that forgot the gate would read
   * nothing rather than another customer's BOM. An owned read requires the project to be the
   * caller's own, for the same reason.
   */
  const readableBy = (projectId: Column | SQL, scope: DemandScope) =>
    scope.kind === 'shared'
      ? exists(
          db.orm
            .select({ one: sql`1` })
            .from(rfqRecipients)
            .where(
              and(
                eq(rfqRecipients.projectId, projectId),
                eq(rfqRecipients.vendorOrgId, scope.vendorOrgId),
              ),
            ),
        )
      : exists(
          db.orm
            .select({ one: sql`1` })
            .from(ownerProject)
            .where(
              and(eq(ownerProject.id, projectId), eq(ownerProject.orgId, scope.orgId)),
            ),
        );

  return {
    /** A project of a type that has a requirement source, or undefined. */
    findProject: async (
      projectId: string,
      scope: DemandScope,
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
            readableBy(projects.id, scope),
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
     * COMPONENT SOURCING: every BOM line of the given projects, each with the stock org's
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
      scope: DemandScope,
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
            // An "Other materials" line is identified by its item name and has no MPN; without
            // the fallback its null broke every MPN comparison downstream.
            mpn: sql<string>`coalesce(${components.mpn}, ${bomLineItems.rawMpn},
              ${bomLineItems.itemName}, '')`.as('line_mpn'),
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
              readableBy(bomLineItems.projectId, scope),
            ),
          ),
      );

      // The stock org's single best item for one line: the catalog match first, then the oldest.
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
            eq(materials.orgId, stockOrgOf(scope)),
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

      const rows = await db.orm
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
          byCatalog: match.byCatalog,
        })
        .from(requirement)
        .leftJoinLateral(match, sql`true`)
        .orderBy(requirement.projectId, requirement.position, requirement.id);
      return rows.map(({ byCatalog, ...row }) => ({
        ...row,
        matchedBy: row.materialId ? (byCatalog ? 'catalog' : 'mpn') : null,
      }));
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
      scope: DemandScope,
    ): Promise<BomFileRows[]> => {
      if (projectIds.length === 0) return [];
      return db.orm
        .selectDistinctOn([bomFiles.projectId], {
          // The JOIN on `assembly_projects` guarantees a project, which the column cannot say.
          projectId: assemblyProjects.id,
          bomFileId: bomFiles.id,
          // The customer's edit (normalised keys) when there is one, else the raw parse.
          rows: sql<unknown>`coalesce(${bomFiles.updatedBom}, ${bomFiles.extractedBom})`,
          buildQuantity: sql<number>`coalesce(${ASSEMBLY_BOARDS_COUNT}, 1)`,
        })
        .from(bomFiles)
        .innerJoin(assemblyProjects, eq(assemblyProjects.id, bomFiles.projectId))
        .where(
          and(
            inArray(bomFiles.projectId, projectIds),
            readableBy(bomFiles.projectId, scope),
          ),
        )
        .orderBy(bomFiles.projectId, desc(bomFiles.createdAt), desc(bomFiles.id));
    },

    /**
     * The stock org's best component item for each normalised MPN, for lines that are not table
     * rows and so cannot be matched in the same query that reads them.
     *
     * Same rule as `listSourcingLines`: the catalog part the MPN resolves to (by
     * `components.mpn_key`) wins over a bare MPN string match. An MPN with no item is simply
     * absent from the result.
     */
    matchComponentsByMpn: async (
      stockOrgId: string,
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
            eq(materials.orgId, stockOrgId),
            eq(materials.itemType, 'component'),
            or(sql`lower(trim(${materials.specs}->>'mpn')) = ${mpnKey}`, byCatalog),
          ),
        )
        .orderBy(mpnKey, desc(byCatalog), asc(materials.createdAt));
    },

    /**
     * PCB FABRICATION: each given fab order, read as the one board it asks for.
     *
     * A fab order is a custom board with no part number, so its requirement is the board itself
     * times the PCB quantity; the spec is returned for the line's description.
     */
    listFabBoards: async (
      projectIds: string[],
      scope: DemandScope,
    ): Promise<FabBoardRow[]> => {
      if (projectIds.length === 0) return [];
      return db.orm
        .select({
          projectId: fabProjects.id,
          name: fabProjects.name,
          baseMaterial: fabProjects.baseMaterial,
          pcbQuantity: fabProjects.pcbQuantity,
          pcbSpecification: fabProjects.pcbSpecification,
        })
        .from(fabProjects)
        .where(
          and(inArray(fabProjects.id, projectIds), readableBy(fabProjects.id, scope)),
        );
    },

    /**
     * The stock org's PCB item for each board name, compared trimmed and lower-cased.
     *
     * By name because that is the only identity a custom board has: a fab delivery is received
     * under its project's name, and a board added by hand is named the same way. The oldest item
     * wins a tie, as for MPNs.
     */
    matchPcbsByName: async (
      stockOrgId: string,
      nameKeys: string[],
    ): Promise<PcbMatchRow[]> => {
      if (nameKeys.length === 0) return [];
      // One array parameter, for the reason given in `matchComponentsByMpn`.
      const keys = sql`unnest(${sql.param(nameKeys)}::text[]) AS k(key)`;
      const nameKey = sql<string>`k.key`;
      return db.orm
        .selectDistinctOn([nameKey], {
          nameKey,
          materialId: materials.id,
          materialCode: materials.materialCode,
          materialName: materials.name,
        })
        .from(keys)
        .innerJoin(
          materials,
          and(
            eq(materials.orgId, stockOrgId),
            eq(materials.itemType, 'pcb'),
            sql`lower(trim(${materials.name})) = ${nameKey}`,
          ),
        )
        .orderBy(nameKey, asc(materials.createdAt));
    },

    /**
     * BOX BUILD: each given project's BOM pairs as saved on the project row (the Component
     * Sourcing stage mirrors them there), with the units it builds.
     *
     * The pairs name uploaded files, not parsed rows: a box build BOM is stored as an attachment,
     * so the service reads the files themselves (see `findDocuments`).
     */
    listBoxBuildBomSets: async (
      projectIds: string[],
      scope: DemandScope,
    ): Promise<BoxBuildBomSetsRow[]> => {
      if (projectIds.length === 0) return [];
      return db.orm
        .select({
          projectId: boxbuildProjects.id,
          orgId: boxbuildProjects.orgId,
          totalUnits: boxbuildProjects.totalUnits,
          bomSets: boxbuildProjects.bomSets,
        })
        .from(boxbuildProjects)
        .where(
          and(
            inArray(boxbuildProjects.id, projectIds),
            readableBy(boxbuildProjects.id, scope),
          ),
        );
    },

    /**
     * The stored files with these ids, each with the org that owns it. The caller keeps only the
     * files its project's owner owns: the ids come out of a jsonb payload, so they are checked
     * against the file's real owner rather than trusted.
     */
    findDocuments: async (ids: string[]): Promise<BomDocumentRow[]> => {
      if (ids.length === 0) return [];
      return db.orm
        .select({
          id: documents.id,
          orgId: documents.orgId,
          filename: documents.filename,
          filekey: documents.filekey,
        })
        .from(documents)
        .where(inArray(documents.id, ids));
    },
  };
};

export type StockDemandRepository = ReturnType<typeof createStockDemandRepository>;
