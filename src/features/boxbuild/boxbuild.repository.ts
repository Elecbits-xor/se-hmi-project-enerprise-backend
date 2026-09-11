import { and, eq, inArray, isNotNull, isNull, notInArray, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  boxbuildProjects,
  boxbuildSections,
  documents,
  projects,
} from '../../db/schema/index.js';
import { createDocumentsRepository } from '../documents/documents.repository.js';
import { addElecbitsRecipient } from '../rfq/rfq.repository.js';
import { BOXBUILD_SECTIONS, type BoxBuildSectionKey } from './boxbuild-sections/index.js';

export type BoxBuildProjectRow = typeof boxbuildProjects.$inferSelect;

export type NewBoxBuildProject = Omit<
  typeof boxbuildProjects.$inferInsert,
  'id' | 'phase' | 'requirementsSubmittedAt' | 'firmwareBoardIndexes'
>;

export type BoxBuildSectionRow = typeof boxbuildSections.$inferSelect;

/** Everything one save needs to write. `boardIndex` is null for a project-scoped section. */
export interface SaveSectionValues {
  projectId: string;
  orgId: string;
  section: BoxBuildSectionKey;
  boardIndex: number | null;
  handledBy: string;
  data: unknown;
  membershipId: string;
  /**
   * When set, written onto `boxbuild_projects.bom_sets` in the same transaction as the
   * section upsert. Only Component Sourcing sends it — that form is the one that owns
   * the BOM pairs, and mirroring them onto the project row is what lets GET project
   * return them without joining the section.
   */
  bomSets?: unknown;
  /**
   * Every document the payload names, already checked to be the org's own. Each is placed on
   * the project with a customer self-share in the same transaction as the section.
   */
  documentIds: readonly string[];
}

/**
 * Which of the two partial unique indexes an upsert must name.
 *
 * Postgres requires the inserting statement to repeat the SAME predicate as the partial
 * index it targets. Get it wrong and the insert either matches no index and 23505s, or
 * silently fails to upsert — the identical trap chat.repository.ts documents for its three
 * per-kind thread indexes. Here the predicate is simply whether the row is about a board.
 */
const sectionConflictTarget = (boardIndex: number | null) =>
  boardIndex === null
    ? {
        target: [boxbuildSections.projectId, boxbuildSections.section],
        targetWhere: sql`${boxbuildSections.boardIndex} IS NULL`,
      }
    : {
        target: [
          boxbuildSections.projectId,
          boxbuildSections.section,
          boxbuildSections.boardIndex,
        ],
        targetWhere: sql`${boxbuildSections.boardIndex} IS NOT NULL`,
      };

/**
 * The form's own order: the eight sections as the accordion presents them, then by board
 * within a section, project-level rows first.
 *
 * Sorted here rather than in SQL because the canonical order is the TS tuple in
 * boxbuild-sections/index.ts, and reproducing it as a SQL `CASE` or an `array_position`
 * literal would be a second copy that drifts the day a section is added. The set is one
 * project's worth — at most eight sections across four boards — so there is nothing to
 * gain from making the database do it.
 */
const inFormOrder = (rows: BoxBuildSectionRow[]): BoxBuildSectionRow[] =>
  [...rows].sort((a, b) => {
    const bySection =
      BOXBUILD_SECTIONS.indexOf(a.section as BoxBuildSectionKey) -
      BOXBUILD_SECTIONS.indexOf(b.section as BoxBuildSectionKey);
    if (bySection !== 0) return bySection;
    return (a.boardIndex ?? 0) - (b.boardIndex ?? 0);
  });

export const createBoxBuildRepository = (db: DbClient) => ({
  create: async (values: NewBoxBuildProject): Promise<BoxBuildProjectRow> =>
    db.transaction(async (tx) => {
      const [parent] = await tx.orm
        .insert(projects)
        .values({
          orgId: values.orgId,
          type: 'boxbuild',
          createdByMembershipId: values.createdByMembershipId,
        })
        .returning({ id: projects.id });

      const [project] = await tx.orm
        .insert(boxbuildProjects)
        .values({ ...values, id: parent.id })
        .returning();

      return project;
    }),

  findById: async (
    orgId: string,
    id: string,
  ): Promise<BoxBuildProjectRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(boxbuildProjects)
      .where(and(eq(boxbuildProjects.id, id), eq(boxbuildProjects.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  /** Every saved section of one project, both scopes, in the form's own order. */
  listSections: async (
    orgId: string,
    projectId: string,
  ): Promise<BoxBuildSectionRow[]> => {
    const rows = await db.orm
      .select()
      .from(boxbuildSections)
      .where(
        and(eq(boxbuildSections.projectId, projectId), eq(boxbuildSections.orgId, orgId)),
      );
    return inFormOrder(rows);
  },

  /**
   * Every saved row of ONE section, ordered by board.
   *
   * Narrower than `listSections` on purpose: the firmware picker needs the fabrication
   * rows and nothing else, and reading all eight sections of every board to use one of
   * them would be the sort of thing that only shows up as a cost once a project has four
   * boards' worth of payloads in it.
   */
  listBoardSections: async (
    orgId: string,
    projectId: string,
    section: BoxBuildSectionKey,
  ): Promise<BoxBuildSectionRow[]> =>
    db.orm
      .select()
      .from(boxbuildSections)
      .where(
        and(
          eq(boxbuildSections.projectId, projectId),
          eq(boxbuildSections.orgId, orgId),
          eq(boxbuildSections.section, section),
          isNotNull(boxbuildSections.boardIndex),
        ),
      )
      .orderBy(boxbuildSections.boardIndex),

  /**
   * One section by its own id, still scoped to the project AND the owning org.
   *
   * The scoping is the point: this is the lookup the VENDOR review paths use, because a
   * reviewer works from a list it just fetched and addresses rows by id rather than by
   * `(section, boardIndex)`. Requiring the project and org to match as well means a section
   * id lifted from another customer's project resolves to nothing, so the id alone is never
   * a handle on someone else's requirements.
   */
  findSectionById: async (
    orgId: string,
    projectId: string,
    sectionId: string,
  ): Promise<BoxBuildSectionRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(boxbuildSections)
      .where(
        and(
          eq(boxbuildSections.id, sectionId),
          eq(boxbuildSections.projectId, projectId),
          eq(boxbuildSections.orgId, orgId),
        ),
      )
      .limit(1);
    return rows[0];
  },

  findSection: async (
    orgId: string,
    projectId: string,
    section: BoxBuildSectionKey,
    boardIndex: number | null,
  ): Promise<BoxBuildSectionRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(boxbuildSections)
      .where(
        and(
          eq(boxbuildSections.projectId, projectId),
          eq(boxbuildSections.orgId, orgId),
          eq(boxbuildSections.section, section),
          boardIndex === null
            ? isNull(boxbuildSections.boardIndex)
            : eq(boxbuildSections.boardIndex, boardIndex),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /**
   * Which of these documents the org owns under its CUSTOMER face — the check a section's
   * file references must pass before the save shares them onto the project. An empty list
   * short-circuits: an empty `IN ()` is not valid SQL, and there is nothing to check.
   */
  findOwnedDocumentIds: async (
    orgId: string,
    documentIds: readonly string[],
  ): Promise<Set<string>> => {
    if (documentIds.length === 0) return new Set();
    const rows = await db.orm
      .select({ id: documents.id })
      .from(documents)
      .where(
        and(
          inArray(documents.id, [...documentIds]),
          eq(documents.orgId, orgId),
          eq(documents.portalType, 'customer'),
        ),
      );
    return new Set(rows.map((row) => row.id));
  },

  /**
   * Insert or overwrite one section. `version` is bumped from the stored value rather
   * than from anything the caller sends, so two concurrent saves cannot both write
   * version 2 — the second reads the first's committed row inside the same statement.
   *
   * `status` is deliberately left alone on conflict: a reviewer may have moved this
   * section to `changes_requested`, and resetting it to `draft` because the customer
   * re-saved would erase the very state that asked them to.
   *
   * When `bomSets` is present the project row is updated in the SAME transaction, so a
   * Component Sourcing save cannot land the section without the mirrored BOM pairs (or
   * the reverse). A caller that omits it leaves the project column alone.
   *
   * Every file the payload names is self-shared onto the project in that transaction too.
   * A document carries no project of its own, so the share is the only thing that puts an
   * attachment on the project — the file room lists it, and the vendor download serves it.
   * Shares are only ever added: re-saving without a file leaves its share in place, the way
   * an upload stays in the owner's library. The vendor download additionally requires a
   * saved section to still name the file, so a file taken back out of the form is not served.
   */
  upsertSection: async (values: SaveSectionValues): Promise<BoxBuildSectionRow> => {
    const write = async (orm: DbClient['orm']) => {
      const { target, targetWhere } = sectionConflictTarget(values.boardIndex);
      const [row] = await orm
        .insert(boxbuildSections)
        .values({
          projectId: values.projectId,
          orgId: values.orgId,
          section: values.section,
          boardIndex: values.boardIndex,
          handledBy: values.handledBy,
          data: values.data,
          updatedByMembershipId: values.membershipId,
        })
        .onConflictDoUpdate({
          target,
          targetWhere,
          set: {
            handledBy: values.handledBy,
            // Replaced, never merged: a section is one form, and merging would leave a
            // field the customer just cleared standing at its old value.
            data: values.data,
            version: sql`${boxbuildSections.version} + 1`,
            updatedByMembershipId: values.membershipId,
            updatedAt: new Date(),
          },
        })
        .returning();
      return row;
    };

    if (values.bomSets === undefined && values.documentIds.length === 0) {
      return write(db.orm);
    }

    return db.transaction(async (tx) => {
      const row = await write(tx.orm);
      if (values.bomSets !== undefined) {
        await tx.orm
          .update(boxbuildProjects)
          .set({ bomSets: values.bomSets, updatedAt: new Date() })
          .where(
            and(
              eq(boxbuildProjects.id, values.projectId),
              eq(boxbuildProjects.orgId, values.orgId),
            ),
          );
      }
      await createDocumentsRepository(tx).createShares(
        {
          documentIds: values.documentIds,
          sharedByOrgId: values.orgId,
          projectId: values.projectId,
          sharedByMembershipId: values.membershipId,
          audiences: [{ orgId: values.orgId, portalType: 'customer' }],
        },
        tx,
      );
      return row;
    });
  },

  /**
   * Replace the firmware board selection, dropping the sections it orphans in the SAME
   * transaction.
   *
   * Deleting is the deliberate half. A firmware section for a deselected board is a row
   * submission neither requires nor accepts, that no endpoint can reach (saving it now
   * 409s) and that no read would ever show as required — leaving it would strand the
   * customer's work somewhere only a DBA could find it. Returning the indexes is what
   * lets the UI say so out loud instead of the rows just vanishing.
   */
  replaceFirmwareSelection: async (
    orgId: string,
    projectId: string,
    boardIndexes: number[],
  ): Promise<{ project: BoxBuildProjectRow; deletedBoardIndexes: number[] }> =>
    db.transaction(async (tx) => {
      const deleted = await tx.orm
        .delete(boxbuildSections)
        .where(
          and(
            eq(boxbuildSections.projectId, projectId),
            eq(boxbuildSections.orgId, orgId),
            eq(boxbuildSections.section, 'firmware'),
            isNotNull(boxbuildSections.boardIndex),
            // An empty selection deselects every board, so there is nothing to exclude —
            // and `notInArray` with an empty list would build a `NOT IN ()` that no
            // Postgres will parse.
            boardIndexes.length > 0
              ? notInArray(boxbuildSections.boardIndex, boardIndexes)
              : undefined,
          ),
        )
        .returning({ boardIndex: boxbuildSections.boardIndex });

      const [project] = await tx.orm
        .update(boxbuildProjects)
        .set({ firmwareBoardIndexes: boardIndexes, updatedAt: new Date() })
        .where(and(eq(boxbuildProjects.id, projectId), eq(boxbuildProjects.orgId, orgId)))
        .returning();

      return {
        project,
        deletedBoardIndexes: deleted
          .map((row) => row.boardIndex)
          .filter((index): index is number => index !== null)
          .sort((a, b) => a - b),
      };
    }),

  /**
   * Close the requirement gathering phase: stamp the project and hand every draft section
   * over to review, in one transaction.
   *
   * The project update carries `phase = 'PROJECT_CREATED'` in its predicate, so a second
   * submit racing the first updates no rows and comes back undefined — the caller turns
   * that into the same 409 its own up-front check would have. Without it both requests
   * would pass that check and both would write.
   *
   * Submitting is also what OPENS the RFQ: elecbits (the platform default vendor) is added
   * as a recipient here. Later than fab/assembly/CS, which seed it at project creation, and
   * deliberately so — a box build project is a shell until its eight sections are filled, so
   * an RFQ raised at creation would put an empty requirement set in the vendor's inbox.
   * Inside this transaction, so the share commits with the phase move or not at all.
   */
  submitRequirements: async (
    orgId: string,
    projectId: string,
    ndaRequired: boolean,
    membershipId: string,
  ): Promise<BoxBuildProjectRow | undefined> =>
    db.transaction(async (tx) => {
      const now = new Date();
      const [project] = await tx.orm
        .update(boxbuildProjects)
        .set({
          phase: 'REQUIREMENTS_SUBMITTED',
          requirementsSubmittedAt: now,
          ndaRequired,
          updatedAt: now,
        })
        .where(
          and(
            eq(boxbuildProjects.id, projectId),
            eq(boxbuildProjects.orgId, orgId),
            eq(boxbuildProjects.phase, 'PROJECT_CREATED'),
          ),
        )
        .returning();

      if (!project) return undefined;

      // Only the drafts: a section a reviewer already moved on keeps the state they put
      // it in, rather than being dragged back to `submitted` by an unrelated event.
      await tx.orm
        .update(boxbuildSections)
        .set({ status: 'submitted', updatedAt: now })
        .where(
          and(
            eq(boxbuildSections.projectId, projectId),
            eq(boxbuildSections.orgId, orgId),
            eq(boxbuildSections.status, 'draft'),
          ),
        );

      // Idempotent on (project, vendor), so a re-submit after an un-submit adds nothing.
      await addElecbitsRecipient(tx, projectId, orgId, membershipId);

      return project;
    }),
});

export type BoxBuildRepository = ReturnType<typeof createBoxBuildRepository>;
