import { and, eq, inArray, isNotNull, isNull, notInArray, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  boxbuildProjects,
  boxbuildSections,
  boxbuildSectionVendorSpecs,
  documents,
  projects,
} from '../../db/schema/index.js';
import type { BoxBuildSectionReviewStatus } from '../../shared/constants/constants.js';
import { createDocumentsRepository } from '../documents/documents.repository.js';
import {
  createPoPiRepository,
  lockProjectCommercials,
} from '../po-pi/po-pi.repository.js';
import { addElecbitsRecipient } from '../rfq/rfq.repository.js';
import type { BoxBuildEngagementMode } from '../../shared/constants/constants.js';
import { BOXBUILD_SECTIONS, type BoxBuildSectionKey } from './boxbuild-sections/index.js';
import {
  createBoxBuildQuotesRepository,
  withdrawForwardTx,
  type WithdrawForwardRules,
} from './boxbuild.quotes.repository.js';
import { createBoxBuildReviewsRepository } from './boxbuild.reviews.repository.js';
import { createProjectPartiesRepository } from '../projects/project-parties.repository.js';

export type BoxBuildProjectRow = typeof boxbuildProjects.$inferSelect;

export type NewBoxBuildProject = Omit<
  typeof boxbuildProjects.$inferInsert,
  'id' | 'phase' | 'requirementsSubmittedAt'
>;

export type BoxBuildSectionRow = typeof boxbuildSections.$inferSelect;
export type BoxBuildVendorSpecRow = typeof boxbuildSectionVendorSpecs.$inferSelect;

/**
 * A section as ONE vendor reads it: its own copy where it has one, otherwise the original.
 * `data`, `handledBy`, `version`, `updatedAt` and `updatedByMembershipId` are the effective ones;
 * `id` and `status` stay the original section's. `originalData` is filled only when a copy
 * exists — when there is none, `data` already is the original and repeating it would only double
 * the payload.
 */
export type BoxBuildEffectiveSectionRow = BoxBuildSectionRow & {
  hasOwnCopy: boolean;
  originalVersion: number;
  originalData: unknown;
};

/** Everything one save of a vendor's copy writes. `sectionId` is the ORIGINAL section's id. */
export interface SaveVendorSpecValues {
  projectId: string;
  orgId: string;
  sectionId: string;
  vendorOrgId: string;
  handledBy: string;
  data: unknown;
  membershipId: string;
  /** Every document the payload names, already checked to be the org's own. */
  documentIds: readonly string[];
}

/**
 * The service's rules for saving a vendor's copy, applied inside the transaction and under the
 * project's commercial lock. Any may throw, which rolls the save back.
 *
 * `assertNotLocked` sees a live PO/PI and an accepted quote as read on the transaction, so an
 * accept or a PO landing a moment earlier is seen rather than raced. `assertVendorAsking` sees the
 * vendor's current verdict on the section, or undefined when it never acted on it.
 */
export interface VendorSpecRules extends WithdrawForwardRules {
  assertNotLocked: (state: {
    hasActiveAgreement: boolean;
    quoteAccepted: boolean;
  }) => void;
  assertVendorAsking: (status: BoxBuildSectionReviewStatus | undefined) => void;
}

/** What one save of a vendor's copy did. */
export interface SavedVendorSpec {
  version: number;
  originalVersion: number;
  forwardWithdrawn: boolean;
}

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
const inFormOrder = <T extends BoxBuildSectionRow>(rows: T[]): T[] =>
  [...rows].sort((a, b) => {
    const bySection =
      BOXBUILD_SECTIONS.indexOf(a.section as BoxBuildSectionKey) -
      BOXBUILD_SECTIONS.indexOf(b.section as BoxBuildSectionKey);
    if (bySection !== 0) return bySection;
    return (a.boardIndex ?? 0) - (b.boardIndex ?? 0);
  });

/** Lay a vendor's copy, if it has one, over the original — the one place that rule lives. */
const toEffectiveRow = (
  section: BoxBuildSectionRow,
  copy: BoxBuildVendorSpecRow | null,
): BoxBuildEffectiveSectionRow =>
  copy
    ? {
        ...section,
        handledBy: copy.handledBy,
        data: copy.data,
        version: copy.version,
        updatedByMembershipId: copy.updatedByMembershipId,
        updatedAt: copy.updatedAt,
        hasOwnCopy: true,
        originalVersion: section.version,
        originalData: section.data,
      }
    : {
        ...section,
        hasOwnCopy: false,
        originalVersion: section.version,
        originalData: null,
      };

export const createBoxBuildRepository = (db: DbClient) => ({
  /** The project's customer: owner org and creator. See project-parties.repository. */
  findCustomer: (projectId: string) =>
    createProjectPartiesRepository(db).findCustomer(projectId),
  /** Where the project was copied from, for its owner; null for an ordinary project. */
  findOrigin: (projectId: string, orgId: string) =>
    createProjectPartiesRepository(db).findOrigin(projectId, orgId),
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
   * Every saved section of one project as ONE vendor reads it — its own copy where it has one,
   * otherwise the original. A single LEFT JOIN on `(section, vendor)`, so a vendor with no copies
   * costs the same query and gets the original back.
   */
  listEffectiveSections: async (
    orgId: string,
    projectId: string,
    vendorOrgId: string,
  ): Promise<BoxBuildEffectiveSectionRow[]> => {
    const rows = await db.orm
      .select({ section: boxbuildSections, copy: boxbuildSectionVendorSpecs })
      .from(boxbuildSections)
      .leftJoin(
        boxbuildSectionVendorSpecs,
        and(
          eq(boxbuildSectionVendorSpecs.sectionId, boxbuildSections.id),
          eq(boxbuildSectionVendorSpecs.vendorOrgId, vendorOrgId),
        ),
      )
      .where(
        and(eq(boxbuildSections.projectId, projectId), eq(boxbuildSections.orgId, orgId)),
      );
    return inFormOrder(rows.map((row) => toEffectiveRow(row.section, row.copy)));
  },

  /** Every vendor's copy on one project, customer-scoped — what the customer's per-vendor review
   *  lays over the originals. Empty until a customer has answered a change request. */
  listVendorCopiesByProject: async (
    orgId: string,
    projectId: string,
  ): Promise<BoxBuildVendorSpecRow[]> =>
    db.orm
      .select()
      .from(boxbuildSectionVendorSpecs)
      .where(
        and(
          eq(boxbuildSectionVendorSpecs.projectId, projectId),
          eq(boxbuildSectionVendorSpecs.orgId, orgId),
        ),
      ),

  /**
   * Save the customer's answer to ONE vendor's change request as that vendor's own copy of the
   * section, and withdraw that vendor's forwarded quote, in one transaction.
   *
   * Takes the project's commercial lock first — the one an accept and a PO take — so the checks
   * for an accepted quote and a live PO/PI are made against committed state and cannot be split
   * from the write by either landing between them. Then, inside `withdrawForwardTx`, the quote
   * sheet: always commercial lock then sheet, the order an accept uses, so the two cannot deadlock.
   *
   * The copy is upserted and NEVER deleted, even when it equals the original: `version` must only
   * ever rise. Deleting an identical copy and later re-creating one would restart the count, and a
   * verdict stamped at the old number would then read as current against different content.
   *
   * Every file the payload names is self-shared onto the project, as `upsertSection` does — the
   * vendor download requires a saved spec of that vendor to name the file. Never writes
   * `boxbuild_projects.bom_sets`: that column mirrors the ORIGINAL, and no vendor-facing read uses it.
   *
   * Returns undefined when the original section is gone.
   */
  saveVendorSpecs: async (
    values: SaveVendorSpecValues,
    rules: VendorSpecRules,
  ): Promise<SavedVendorSpec | undefined> =>
    db.transaction(async (tx) => {
      await lockProjectCommercials(tx, values.projectId);

      const [original] = await tx.orm
        .select()
        .from(boxbuildSections)
        .where(
          and(
            eq(boxbuildSections.id, values.sectionId),
            eq(boxbuildSections.projectId, values.projectId),
            eq(boxbuildSections.orgId, values.orgId),
          ),
        )
        .limit(1);
      if (!original) return undefined;

      // One after another, not `Promise.all`: these run on the transaction's single connection,
      // and `pg` deprecates issuing a query while another is still in flight on the same client.
      const agreement = await createPoPiRepository(tx).findActiveByProject(
        values.projectId,
      );
      const sheet = await createBoxBuildQuotesRepository(tx).findSheet(
        values.orgId,
        values.projectId,
      );
      const review = await createBoxBuildReviewsRepository(tx).findByVendorSection(
        values.vendorOrgId,
        values.sectionId,
      );
      rules.assertNotLocked({
        hasActiveAgreement: agreement !== undefined,
        quoteAccepted: sheet?.acceptedOrgSelectionId != null,
      });
      rules.assertVendorAsking(review?.status as BoxBuildSectionReviewStatus | undefined);

      const forwardWithdrawn = await withdrawForwardTx(
        tx,
        {
          projectId: values.projectId,
          customerOrgId: values.orgId,
          vendorOrgId: values.vendorOrgId,
        },
        rules,
      );

      const now = new Date();
      const [copy] = await tx.orm
        .insert(boxbuildSectionVendorSpecs)
        .values({
          sectionId: values.sectionId,
          projectId: values.projectId,
          orgId: values.orgId,
          vendorOrgId: values.vendorOrgId,
          handledBy: values.handledBy,
          data: values.data,
          // First copy: one above the original, so the vendor's numbers sit on one sequence.
          version: original.version + 1,
          updatedByMembershipId: values.membershipId,
        })
        .onConflictDoUpdate({
          target: [
            boxbuildSectionVendorSpecs.vendorOrgId,
            boxbuildSectionVendorSpecs.sectionId,
          ],
          set: {
            handledBy: values.handledBy,
            // Replaced, never merged, for the reason `upsertSection` gives.
            data: values.data,
            version: sql`${boxbuildSectionVendorSpecs.version} + 1`,
            updatedByMembershipId: values.membershipId,
            updatedAt: now,
          },
        })
        .returning();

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

      return {
        version: copy.version,
        originalVersion: original.version,
        forwardWithdrawn,
      };
    }),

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
   * One section, row-locked until the surrounding transaction ends — the read half of an edit
   * that changes part of the stored payload (a file attached from the checklist, an answer's
   * files copied into a slot). A section save replaces the payload whole and needs no lock, but
   * a partial edit reads the payload, changes it and writes it back, and without the lock two
   * such edits landing together would each write back a payload missing the other's file.
   * Must be called on a transaction's repository.
   */
  lockSection: async (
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
      .limit(1)
      .for('update');
    return rows[0];
  },

  /**
   * One section as ONE vendor reads it — its own copy where it has one, otherwise the original.
   *
   * The single-section twin of `listEffectiveSections`, for the customer's detail read once a
   * vendor has committed to the project: from then on the spec being built is that vendor's, not
   * the original the customer submitted. Same predicate as `findSection`, same overlay rule as the
   * list, so the two cannot disagree about what a vendor sees.
   */
  findEffectiveSection: async (
    orgId: string,
    projectId: string,
    section: BoxBuildSectionKey,
    boardIndex: number | null,
    vendorOrgId: string,
  ): Promise<BoxBuildEffectiveSectionRow | undefined> => {
    const rows = await db.orm
      .select({ section: boxbuildSections, copy: boxbuildSectionVendorSpecs })
      .from(boxbuildSections)
      .leftJoin(
        boxbuildSectionVendorSpecs,
        and(
          eq(boxbuildSectionVendorSpecs.sectionId, boxbuildSections.id),
          eq(boxbuildSectionVendorSpecs.vendorOrgId, vendorOrgId),
        ),
      )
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
    const row = rows[0];
    return row ? toEffectiveRow(row.section, row.copy) : undefined;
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
   * Record sourcing or manufacturing. Choosing MANUFACTURING clears the sourcing list, so a
   * project switched back cannot carry a stale scope into a later switch to SOURCING.
   *
   * Guarded on `phase = 'PROJECT_CREATED'` like submit: the scope decides what is owed, priced
   * and reviewed, so it must not move under a vendor. Undefined when that guard matched nothing.
   */
  setEngagementMode: async (
    orgId: string,
    projectId: string,
    mode: BoxBuildEngagementMode,
  ): Promise<BoxBuildProjectRow | undefined> => {
    const [project] = await db.orm
      .update(boxbuildProjects)
      .set({
        engagementMode: mode,
        ...(mode === 'MANUFACTURING' ? { sourcingSections: [] } : {}),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(boxbuildProjects.id, projectId),
          eq(boxbuildProjects.orgId, orgId),
          eq(boxbuildProjects.phase, 'PROJECT_CREATED'),
        ),
      )
      .returning();
    return project;
  },

  /**
   * Open one more stage on a SOURCING project. Appended in SQL rather than read-modify-written,
   * so two tabs adding different stages at once both land; the `NOT (section = ANY(...))`
   * predicate makes a repeat a no-op that still returns the row.
   */
  addSourcingSection: async (
    orgId: string,
    projectId: string,
    section: BoxBuildSectionKey,
  ): Promise<BoxBuildProjectRow | undefined> => {
    const scope = and(
      eq(boxbuildProjects.id, projectId),
      eq(boxbuildProjects.orgId, orgId),
      eq(boxbuildProjects.phase, 'PROJECT_CREATED'),
      eq(boxbuildProjects.engagementMode, 'SOURCING'),
    );
    const [added] = await db.orm
      .update(boxbuildProjects)
      .set({
        sourcingSections: sql`array_append(${boxbuildProjects.sourcingSections}, ${section})`,
        updatedAt: new Date(),
      })
      .where(
        and(scope, sql`NOT (${section} = ANY(${boxbuildProjects.sourcingSections}))`),
      )
      .returning();
    if (added) return added;

    const [existing] = await db.orm.select().from(boxbuildProjects).where(scope).limit(1);
    return existing;
  },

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
    /**
     * Set for a SOURCING project: the sections it buys. Anything else saved on the project — a
     * draft from before the customer switched to sourcing — is deleted here, because every
     * review and approval gate works over the saved rows, and a stage nobody is buying would
     * otherwise be submitted, reviewed and block the quote.
     */
    sectionsInScope?: BoxBuildSectionKey[],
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

      if (sectionsInScope) {
        await tx.orm
          .delete(boxbuildSections)
          .where(
            and(
              eq(boxbuildSections.projectId, projectId),
              eq(boxbuildSections.orgId, orgId),
              notInArray(boxbuildSections.section, sectionsInScope),
            ),
          );
      }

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
