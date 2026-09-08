import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import createError from 'http-errors';
import type { DbClient } from '../../db/client.js';
import { bomFiles, bomLineItems, csProjects, projects } from '../../db/schema/index.js';
import type { UpdateBomInput } from '../bom/bom.schema.js';
import { createDocumentsRepository } from '../documents/documents.repository.js';
import { addElecbitsRecipient } from '../rfq/rfq.repository.js';

/** Component-sourcing data access — the only place this feature touches the DB. */
export type ProjectRow = typeof csProjects.$inferSelect;

/** What a caller supplies to create a project: everything but the identity, which
 *  is minted by the `projects` supertype and copied down (see createWithBoms). */
export type NewProject = Omit<typeof csProjects.$inferInsert, 'id'>;

/** A row of `bom_files.updated_bom` — the frontend-normalized BOM (validated by
 *  updateBomSchema): fixed keys regardless of the original file's column labels. */
type UpdatedBomRow = UpdateBomInput['updatedBom'][number];

export const createComponentSourcingRepository = (db: DbClient) => ({
  /**
   * Insert a project and attach one or more existing BOMs in one transaction. A
   * project is two rows: the `projects` supertype that owns the identity, and the
   * `cs_projects` detail that reuses that id — so the supertype goes in first and
   * its id is copied down. Everything else hangs off that id: the link to a BOM
   * lives on `bom_files.project_id`, so the BOMs are claimed next. The update's
   * WHERE enforces — atomically, so there's no TOCTOU race — that each BOM exists,
   * belongs to this org, and isn't already attached to another project. We then
   * require the number of rows claimed to equal the number of (distinct) ids asked
   * for; any shortfall means at least one BOM was missing, cross-org, or already
   * linked, so the whole thing rolls back.
   */
  createWithBoms: async (values: NewProject, bomFileIds: string[]): Promise<ProjectRow> =>
    db.transaction(async (tx) => {
      const uniqueIds = [...new Set(bomFileIds)];
      const [parent] = await tx.orm
        .insert(projects)
        .values({
          orgId: values.orgId,
          type: 'component_sourcing',
          createdByMembershipId: values.createdByMembershipId,
        })
        .returning({ id: projects.id });
      const [project] = await tx.orm
        .insert(csProjects)
        .values({ ...values, id: parent.id })
        .returning();

      const linked = await tx.orm
        .update(bomFiles)
        .set({ projectId: project.id, updatedAt: new Date() })
        .where(
          and(
            inArray(bomFiles.id, uniqueIds),
            eq(bomFiles.orgId, values.orgId),
            isNull(bomFiles.projectId),
          ),
        )
        .returning({ id: bomFiles.id, updatedBom: bomFiles.updatedBom });

      if (linked.length !== uniqueIds.length) {
        throw createError(
          409,
          'One or more BOM files were not found or are already linked to a project',
          { code: 'BOM_NOT_LINKABLE' },
        );
      }

      // A document has no project link of its own any more, so the claim is mirrored as a
      // self-share — otherwise "all the paperwork for this project" would omit the BOM the
      // project was created FROM. Audience is the creating org on its customer face: this
      // path is mounted on the customer tree only, so the files are customer-side by
      // construction. A bom_files id IS its document's id (subtype of `documents`), so the
      // claimed ids can be reused directly. Inside this transaction, so it lands or rolls
      // back with the claim.
      await createDocumentsRepository(tx).createShares(
        {
          documentIds: linked.map((b) => b.id),
          sharedByOrgId: values.orgId,
          projectId: project.id,
          sharedByMembershipId: values.createdByMembershipId,
          audiences: [{ orgId: values.orgId, portalType: 'customer' }],
        },
        tx,
      );

      // Materialize the enrichment queue in the SAME transaction: one pending
      // bom_line_item per BOM line, so a created project always has its queue.
      // updated_bom (returned by the link-update above) is the frontend-normalized
      // BOM (validated by updateBomSchema): an array of
      // { mpn, quantity, manufacturer?, description?, ... }.
      const lineRows: (typeof bomLineItems.$inferInsert)[] = [];
      for (const bom of linked) {
        const rows = (bom.updatedBom ?? []) as UpdatedBomRow[];
        rows.forEach((row, position) => {
          const rawMpn = row.mpn.trim();
          const quantity = Math.round(row.quantity);
          // A line needs a real MPN and a positive quantity to be quotable — skip
          // anything else rather than queue an unsourceable row.
          if (rawMpn === '' || !Number.isFinite(quantity) || quantity <= 0) {
            return;
          }

          lineRows.push({
            bomFileId: bom.id,
            orgId: values.orgId,
            projectId: project.id,
            position, // preserves the BOM row order for the quotations screen
            rawMpn,
            quantity,
            manufacturerHint: row.manufacturer?.trim() || undefined,
            descriptionHint: row.description?.trim() || undefined,
            designatorHint: row.designator?.trim() || undefined,
          });
        });
      }

      if (lineRows.length > 0) {
        await tx.orm.insert(bomLineItems).values(lineRows);
      }

      // Elecbits (the default vendor) is an RFQ recipient of every project from the start.
      await addElecbitsRecipient(
        tx,
        parent.id,
        values.orgId,
        values.createdByMembershipId ?? null,
      );

      return project;
    }),

  /** A project scoped to its org (tenant isolation on read). */
  findById: async (orgId: string, id: string): Promise<ProjectRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(csProjects)
      .where(and(eq(csProjects.id, id), eq(csProjects.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  /**
   * The BOM file ids attached to a project (via bom_files.project_id), oldest
   * first. Scoped by org so a caller only ever sees their own org's BOMs.
   */
  findBomFileIds: async (orgId: string, projectId: string): Promise<string[]> => {
    const rows = await db.orm
      .select({ id: bomFiles.id })
      .from(bomFiles)
      .where(and(eq(bomFiles.projectId, projectId), eq(bomFiles.orgId, orgId)))
      .orderBy(asc(bomFiles.createdAt));
    return rows.map((r) => r.id);
  },
});

export type ComponentSourcingRepository = ReturnType<
  typeof createComponentSourcingRepository
>;
