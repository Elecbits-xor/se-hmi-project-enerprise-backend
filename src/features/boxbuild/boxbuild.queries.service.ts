import createError, { isHttpError } from 'http-errors';
import type { Logger } from 'pino';
import type { DbClient } from '../../db/client.js';
import {
  isBoxBuildRequirementsSubmitted,
  MAX_BOX_BUILD_REQUIREMENT_QUERIES_PER_PROJECT,
  type BoxBuildRequirementQueryEventType,
  type BoxBuildRequirementQueryKind,
  type BoxBuildRequirementQueryStatus,
} from '../../shared/constants/constants.js';
import {
  isBoxBuildSection,
  sectionScope,
  type BoxBuildSectionKey,
  type FileRef,
} from './boxbuild-sections/index.js';
import {
  attachFilesAtPath,
  isSectionFilePath,
  sectionFilePaths,
} from './boxbuild-sections/section-file-paths.js';
import type { BoxBuildIntakeRepository } from './boxbuild.intake.repository.js';
import type { BoxBuildPhaseReader } from './boxbuild.production.service.js';
import { toRequirementQuery } from './boxbuild.queries.dto.js';
import {
  isQueryClosed,
  nextQueryStatus,
  QUERY_ACTION_EVENTS,
} from './boxbuild.queries.flow.js';
import {
  createBoxBuildQueriesRepository,
  isUniqueViolation,
  type BoxBuildQueriesRepository,
  type BoxBuildRequirementQueryPatch,
  type BoxBuildRequirementQueryRow,
  type NewBoxBuildRequirementQueryEvent,
} from './boxbuild.queries.repository.js';
import type {
  AnswerRequirementQueryInput,
  RequirementQuery,
  RequirementQueryAnswerResult,
  RequirementQueryInput,
  RequirementQueryList,
  RequirementQueryPatchInput,
  SlotNoteInput,
} from './boxbuild.queries.schema.js';
import {
  createBoxBuildRepository,
  type BoxBuildProjectRow,
  type BoxBuildRepository,
} from './boxbuild.repository.js';
import { isSectionInScope } from './boxbuild.scope.js';
import {
  assertSectionInScope,
  createSectionWriter,
  resolveBoardIndex,
} from './boxbuild.section-write.js';

/** Who acts: the org they act for and their own membership — stamped on the row and its event. */
export interface QueryActor {
  orgId: string;
  membershipId: string;
}

/** A customer-tree call: the caller's own org owns the project. */
export interface CustomerQueryCtx extends QueryActor {
  projectId: string;
}

/** An intake-tree call: the project the intake gate resolved, and the Elecbits operator. */
export interface OperatorQueryCtx {
  project: BoxBuildProjectRow;
  actor: QueryActor;
}

/** Where a question points: a stage, a board of it, and the file slot its answer fills. */
interface QuestionAddress {
  section: string | null;
  boardIndex: number | null;
  targetPath: string | null;
}

/** Whether an answer's files were also copied into the section, and why not when they were not
 *  — kept on the event and the log line, since "why is my file not in the form" will be asked. */
type SectionCopy = { mapped: true } | { mapped: false; reason: string };

// A cleared free-text field is stored as null, not '', so "no detail" has one representation.
const blankToNull = (value: string | null | undefined): string | null | undefined =>
  value === undefined ? undefined : value ? value : null;

/** What a deleted row looked like, for the event that outlives it. */
const snapshotOf = (row: BoxBuildRequirementQueryRow): Record<string, unknown> => ({
  kind: row.kind,
  title: row.title,
  status: row.status,
  section: row.section,
  boardIndex: row.boardIndex,
  slotKey: row.slotKey,
  targetPath: row.targetPath,
  answerText: row.answerText,
  answerFiles: row.answerFiles,
});

/**
 * Box build requirement queries: Elecbits' gap questions on a customer's requirements, the
 * customer's answers, and the notes a customer leaves on a checklist slot instead of a file.
 * Functions + DI.
 *
 * Every write is one transaction that locks the query row first, applies the transition rule
 * from boxbuild.queries.flow.ts to the status it just read, writes the change and its history
 * line together — there is no audit_log table here; `boxbuild_requirement_query_events` is the
 * trail — and commits. `db` is a dependency for that reason: each write builds its repositories
 * on its own transaction, as the production service does.
 *
 * The customer tree reaches a query through its own org's project. The intake tree hands in a
 * project the intake service has already gated to Elecbits; this service does not decide who
 * Elecbits is.
 */
export const createBoxBuildQueriesService = (deps: {
  db: DbClient;
  repo: BoxBuildQueriesRepository;
  boxbuild: Pick<BoxBuildRepository, 'findById'>;
  /** Which customer documents are on a project as the intake shows it — what an operator's
   *  reference attachment must already be. */
  projectDocuments: Pick<BoxBuildIntakeRepository, 'findCustomerDocuments'>;
  phases: Pick<BoxBuildPhaseReader, 'stateOf' | 'assertNotInProduction'>;
  log: Logger;
}) => {
  const { db, repo, boxbuild, projectDocuments, phases, log } = deps;

  // 404, never 403, for another org's project: a caller who cannot see it should not learn it exists.
  const loadProject = async (
    orgId: string,
    projectId: string,
  ): Promise<BoxBuildProjectRow> => {
    const project = await boxbuild.findById(orgId, projectId);
    if (!project) throw createError(404, 'Project not found');
    return project;
  };

  const viewOf = async (
    orgId: string,
    projectId: string,
    id: string,
  ): Promise<RequirementQuery> => {
    const view = await repo.findView(orgId, projectId, id);
    // Written a moment ago in a committed transaction; a miss means it was deleted since.
    if (!view) throw createError(404, 'Query not found');
    return toRequirementQuery(view);
  };

  const eventOf = (
    row: Pick<BoxBuildRequirementQueryRow, 'id' | 'projectId' | 'orgId'>,
    eventType: BoxBuildRequirementQueryEventType,
    actor: QueryActor,
    details: Record<string, unknown>,
  ): NewBoxBuildRequirementQueryEvent => ({
    queryId: row.id,
    projectId: row.projectId,
    orgId: row.orgId,
    eventType,
    actorMembershipId: actor.membershipId,
    actorOrgId: actor.orgId,
    details,
  });

  /**
   * A bound on the table, not a rule about review. Counted inside the writing transaction but
   * without a lock, so two bulk raises landing together can overshoot it by one batch — fine for
   * a cap whose only job is to stop a runaway loop.
   */
  const assertRoomFor = async (
    queries: BoxBuildQueriesRepository,
    project: BoxBuildProjectRow,
    adding: number,
  ): Promise<void> => {
    const count = await queries.countByProject(project.orgId, project.id);
    if (count + adding > MAX_BOX_BUILD_REQUIREMENT_QUERIES_PER_PROJECT) {
      throw createError(
        409,
        `A project can hold at most ${MAX_BOX_BUILD_REQUIREMENT_QUERIES_PER_PROJECT} questions and notes; this one has ${count}`,
        { code: 'BOXBUILD_QUERY_LIMIT' },
      );
    }
  };

  /** Slot notes stand in for files in the requirement form, so they freeze with it. */
  const assertNotesOpen = (project: BoxBuildProjectRow): void => {
    if (isBoxBuildRequirementsSubmitted(project.phase)) {
      throw createError(
        409,
        'Requirements have been submitted, so the notes left on file slots can no longer be changed',
        { code: 'BOXBUILD_SECTION_FROZEN' },
      );
    }
  };

  /**
   * A question's stage, board and target slot must describe a place that exists on this
   * project: a board only on a per-board stage and within `boardsCount`, and a target slot only
   * from the stage's whitelist — on a per-board stage, of a named board, or the answer's files
   * would have no section row to land in. Firmware opt-in is not enforced: a question may well
   * be WHY a board is or is not opted in.
   */
  const assertQuestionAddress = (
    project: BoxBuildProjectRow,
    address: QuestionAddress,
    label: string,
  ): void => {
    const { section, boardIndex, targetPath } = address;
    if (section === null) {
      if (boardIndex !== null) {
        throw createError(400, `${label}: boardIndex needs a section`);
      }
      if (targetPath !== null) {
        throw createError(400, `${label}: targetPath needs a section`, {
          code: 'BOXBUILD_FILE_PATH_INVALID',
        });
      }
      return;
    }
    // Stored values were validated on the way in; a section key read back from a row is only
    // ever one of the eight, but the guard keeps the cast honest.
    if (!isBoxBuildSection(section)) {
      throw createError(400, `${label}: unknown section "${section}"`);
    }

    const scope = sectionScope(section);
    if (scope === 'project' && boardIndex !== null) {
      throw createError(
        400,
        `${label}: section "${section}" describes the whole product, not a board; boardIndex must be null`,
      );
    }
    if (boardIndex !== null && boardIndex > project.boardsCount) {
      throw createError(
        400,
        `${label}: boardIndex must be between 1 and ${project.boardsCount} — this project has boardsCount ${project.boardsCount}`,
      );
    }

    if (targetPath === null) return;
    if (!isSectionFilePath(section, targetPath)) {
      throw createError(
        400,
        `${label}: "${targetPath}" is not a file slot of ${section}`,
        {
          code: 'BOXBUILD_FILE_PATH_INVALID',
          details: { allowed: sectionFilePaths(section) },
        },
      );
    }
    if (scope === 'board' && boardIndex === null) {
      throw createError(
        400,
        `${label}: the file slots of ${section} are per board, so a targetPath needs a boardIndex`,
        { code: 'BOXBUILD_FILE_PATH_INVALID' },
      );
    }
  };

  /**
   * Elecbits' reference attachments, checked and rebuilt. Each must be a customer document
   * already ON this project — named by a saved section or by one of its queries — not merely any
   * document the customer owns: an attachment is itself one of the things that puts a file in
   * the intake's list and download, so taking any customer id would let the operator grant
   * itself the customer's whole library. Each ref is rebuilt from the stored document rather
   * than kept as sent, so the name and link the customer is shown are the file's own.
   */
  const resolveAttachments = async (
    project: BoxBuildProjectRow,
    lists: readonly FileRef[][],
  ): Promise<FileRef[][]> => {
    const ids = [...new Set(lists.flat().map((ref) => ref.documentId))];
    const rows = await projectDocuments.findCustomerDocuments(
      project.orgId,
      project.id,
      ids,
    );
    const stored = new Map<string, FileRef>(
      rows.map((row) => [
        row.id,
        {
          documentId: row.id,
          filename: row.filename,
          key: row.filekey,
          location: row.filelocation,
        },
      ]),
    );
    // Every id is on the project or this is a 400 — and the same 400 whether the document is
    // the customer's elsewhere or nobody's, so the error tells the operator nothing new.
    const missing = ids.filter((id) => !stored.has(id));
    if (missing.length > 0) {
      throw createError(
        400,
        `${missing.length} attachment(s) are not files on this project. Attach a file its sections or its queries already hold`,
        { code: 'BOXBUILD_FILE_NOT_FOUND', details: { missing } },
      );
    }
    return lists.map((refs) => refs.map((ref) => stored.get(ref.documentId)!));
  };

  /**
   * Copy an answer's files into the section slot the question names, through the same checks
   * and write a form save or a checklist attach runs — on the answer's own transaction, so the
   * answer and the section change commit together or not at all.
   *
   * Only while the project is a draft: after submission the original spec is frozen, and the
   * files simply stay on the answer. Every other reason the slot cannot take them — the section
   * not saved yet, a single-file slot sent several, a merged payload the schema refuses — also
   * leaves the answer standing rather than failing it, since the customer's reply is worth
   * keeping whether or not the form could absorb it.
   */
  const copyAnswerIntoSection = async (
    tx: DbClient,
    input: {
      project: BoxBuildProjectRow;
      row: BoxBuildRequirementQueryRow;
      files: FileRef[];
      membershipId: string;
      frozen: boolean;
    },
  ): Promise<SectionCopy> => {
    const { project, row, files } = input;
    if (!row.section || !row.targetPath)
      return { mapped: false, reason: 'no target slot' };
    if (files.length === 0) return { mapped: false, reason: 'no files in the answer' };
    if (input.frozen) return { mapped: false, reason: 'project is past its draft' };
    if (!isBoxBuildSection(row.section))
      return { mapped: false, reason: 'unknown section' };
    const section: BoxBuildSectionKey = row.section;
    if (!isSectionInScope(project, section)) {
      return { mapped: false, reason: 'section is not one of the sourcing stages' };
    }

    // Catching is the point here, not a habit: each of these refusals means "do not copy", and
    // all of them are raised before anything is written, so the transaction carries on intact.
    // Anything that is not a 4xx — a database error — still aborts the whole answer.
    const notCopied = (err: unknown): SectionCopy => {
      if (isHttpError(err) && err.statusCode < 500) {
        return { mapped: false, reason: err.message };
      }
      throw err;
    };

    let boardIndex: number | null;
    try {
      // The board was range-checked when the question was raised; the project may have moved
      // since (a board taken out of the firmware selection), and the save path's rule decides.
      boardIndex = resolveBoardIndex(project, section, row.boardIndex);
    } catch (err) {
      return notCopied(err);
    }

    const sections = createBoxBuildRepository(tx);
    const current = await sections.lockSection(
      project.orgId,
      project.id,
      section,
      boardIndex,
    );
    if (!current) return { mapped: false, reason: 'section not saved yet' };

    const edit = attachFilesAtPath(section, current.data, row.targetPath, files);
    if (!edit.ok) return { mapped: false, reason: edit.reason };
    // Every file is already in the slot — nothing to write, and the slot does hold them.
    if (!edit.changed) return { mapped: true };

    try {
      await createSectionWriter({ repo: sections }).write({
        projectId: project.id,
        orgId: project.orgId,
        section,
        boardIndex,
        body: edit.data,
        membershipId: input.membershipId,
      });
    } catch (err) {
      return notCopied(err);
    }
    return { mapped: true };
  };

  // ── Customer tree ──────────────────────────────────────────────────────────

  /** The customer's list: every question and slot note, minus what Elecbits withdrew. */
  const listForCustomer = async (
    orgId: string,
    projectId: string,
  ): Promise<RequirementQueryList> => {
    await loadProject(orgId, projectId);
    const rows = await repo.listViews(orgId, projectId, { includeWithdrawn: false });
    return { queries: rows.map(toRequirementQuery) };
  };

  /**
   * Answer one question, replacing any earlier answer. The files must be the customer's own
   * and are self-shared onto the project, as a section save shares the files it names, so they
   * appear in the project's file room. A resolved or withdrawn question is closed (409).
   */
  const answer = async (
    ctx: CustomerQueryCtx & { queryId: string },
    input: AnswerRequirementQueryInput,
  ): Promise<RequirementQueryAnswerResult> => {
    const project = await loadProject(ctx.orgId, ctx.projectId);
    const files = input.files ?? [];
    const text = input.text ? input.text : null;

    const { isProductionLocked } = await phases.stateOf(ctx.orgId, project.id);
    const actor: QueryActor = { orgId: ctx.orgId, membershipId: ctx.membershipId };

    const copy = await db.transaction(async (tx) => {
      const queries = createBoxBuildQueriesRepository(tx);
      const row = await queries.lock(ctx.orgId, project.id, ctx.queryId);
      if (!row || row.kind !== 'question') throw createError(404, 'Question not found');

      const status = row.status as BoxBuildRequirementQueryStatus;
      if (isQueryClosed(status)) {
        throw createError(
          409,
          `This question is ${status} and can no longer be answered`,
          {
            code: 'BOXBUILD_QUERY_CLOSED',
          },
        );
      }

      // Checked after the 404 and the 409, so an unknown or closed question answers as such
      // whatever files were sent. These ids are what gets shared.
      const documentIds = await createSectionWriter({
        repo: createBoxBuildRepository(tx),
      }).assertOwnedDocuments(ctx.orgId, files);

      const now = new Date();
      await queries.update(row.id, {
        status: 'answered',
        answerText: text,
        answerFiles: files,
        answeredAt: now,
        answeredByMembershipId: ctx.membershipId,
        updatedAt: now,
      });
      await queries.shareOnProject({
        orgId: ctx.orgId,
        projectId: project.id,
        documentIds,
        membershipId: ctx.membershipId,
      });

      const copied = await copyAnswerIntoSection(tx, {
        project,
        row,
        files,
        membershipId: ctx.membershipId,
        frozen: isBoxBuildRequirementsSubmitted(project.phase) || isProductionLocked,
      });

      // The full answer goes on the event: the row keeps only the latest one, and what was
      // said before a reopen is exactly what the history is for.
      await queries.insertEvents([
        eventOf(row, 'answered', actor, {
          previousStatus: status,
          text,
          files,
          targetPath: row.targetPath,
          mappedToSection: copied.mapped,
          ...(copied.mapped ? {} : { notMappedReason: copied.reason }),
        }),
      ]);
      return copied;
    });

    log.info(
      {
        orgId: ctx.orgId,
        projectId: project.id,
        queryId: ctx.queryId,
        fileCount: files.length,
        mappedToSection: copy.mapped,
        notMappedReason: copy.mapped ? undefined : copy.reason,
      },
      'boxbuild requirement question answered',
    );

    return {
      query: await viewOf(ctx.orgId, project.id, ctx.queryId),
      mappedToSection: copy.mapped,
    };
  };

  /**
   * Leave (or replace) the note on one file slot. A note that changes is a new statement for
   * Elecbits to look at, so it goes back to `answered` whatever was decided about the old one.
   */
  const putSlotNote = async (
    ctx: CustomerQueryCtx,
    input: SlotNoteInput,
  ): Promise<RequirementQuery> => {
    const project = await loadProject(ctx.orgId, ctx.projectId);
    // Frozen first: on a submitted project every note is closed, whatever its slot.
    assertNotesOpen(project);
    await phases.assertNotInProduction(ctx.orgId, project.id);
    const boardIndex = resolveBoardIndex(project, input.section, input.boardIndex);
    assertSectionInScope(project, input.section);

    const actor: QueryActor = { orgId: ctx.orgId, membershipId: ctx.membershipId };
    const address = { section: input.section, boardIndex, slotKey: input.slotKey };

    const run = () =>
      db.transaction(async (tx) => {
        const queries = createBoxBuildQueriesRepository(tx);
        const existing = await queries.lockSlotNote(ctx.orgId, project.id, address);
        const now = new Date();
        const note = {
          title: input.label,
          answerText: input.text,
          status: 'answered',
          answeredAt: now,
          answeredByMembershipId: ctx.membershipId,
          resolvedAt: null,
          resolvedByMembershipId: null,
          updatedAt: now,
        } satisfies BoxBuildRequirementQueryPatch;

        let row: BoxBuildRequirementQueryRow;
        if (existing) {
          row = await queries.update(existing.id, note);
        } else {
          await assertRoomFor(queries, project, 1);
          [row] = await queries.insertMany([
            {
              projectId: project.id,
              orgId: ctx.orgId,
              kind: 'slot_note',
              ...address,
              // A note answers itself, so it never blocks and has nothing to steer.
              responseKind: 'text',
              isBlocking: false,
              createdByMembershipId: ctx.membershipId,
              createdByOrgId: ctx.orgId,
              ...note,
            },
          ]);
        }

        await queries.insertEvents([
          eventOf(row, 'noted', actor, {
            ...address,
            label: input.label,
            text: input.text,
            replaced: existing
              ? { status: existing.status, text: existing.answerText }
              : null,
          }),
        ]);
        return { row, created: !existing };
      });

    // Two FIRST notes on one slot at once both find no row and both insert; the unique index
    // refuses the second, and running again finds the first and updates it — the answer the
    // sequential path gives. Postgres aborts a transaction on a 23505, so the retry is a new one.
    let saved: Awaited<ReturnType<typeof run>>;
    try {
      saved = await run();
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      saved = await run();
    }

    log.info(
      {
        orgId: ctx.orgId,
        projectId: project.id,
        queryId: saved.row.id,
        section: input.section,
        boardIndex,
        slotKey: input.slotKey,
        created: saved.created,
      },
      'boxbuild slot note saved',
    );

    return viewOf(ctx.orgId, project.id, saved.row.id);
  };

  /** Take a slot note back. Only the customer's own notes; a question id is a 404 here. */
  const deleteSlotNote = async (
    ctx: CustomerQueryCtx,
    queryId: string,
  ): Promise<void> => {
    const project = await loadProject(ctx.orgId, ctx.projectId);
    assertNotesOpen(project);
    await phases.assertNotInProduction(ctx.orgId, project.id);

    const actor: QueryActor = { orgId: ctx.orgId, membershipId: ctx.membershipId };
    const removed = await db.transaction(async (tx) => {
      const queries = createBoxBuildQueriesRepository(tx);
      const row = await queries.lock(ctx.orgId, project.id, queryId);
      if (!row || row.kind !== 'slot_note') throw createError(404, 'Slot note not found');
      await queries.remove(row.id);
      await queries.insertEvents([eventOf(row, 'note_removed', actor, snapshotOf(row))]);
      return row;
    });

    log.info(
      {
        orgId: ctx.orgId,
        projectId: project.id,
        queryId,
        section: removed.section,
        boardIndex: removed.boardIndex,
        slotKey: removed.slotKey,
      },
      'boxbuild slot note removed',
    );
  };

  // ── Intake tree (Elecbits) ─────────────────────────────────────────────────

  /** Every query on the project, withdrawn ones included — Elecbits reviews its own history. */
  const listForOperator = async (
    project: BoxBuildProjectRow,
  ): Promise<RequirementQuery[]> =>
    (await repo.listViews(project.orgId, project.id, { includeWithdrawn: true })).map(
      toRequirementQuery,
    );

  /**
   * Raise a review's worth of questions at once. Reference attachments must be the customer's
   * files already on this project — Elecbits points at what the customer gave it, it does not
   * hand over its own through this. A question without a `sortOrder` goes after the project's
   * last one.
   */
  const createQueries = async (
    ctx: OperatorQueryCtx,
    inputs: RequirementQueryInput[],
  ): Promise<RequirementQuery[]> => {
    const { project, actor } = ctx;
    inputs.forEach((input, i) =>
      assertQuestionAddress(
        project,
        {
          section: input.section ?? null,
          boardIndex: input.boardIndex ?? null,
          targetPath: input.targetPath ?? null,
        },
        `queries.${i}`,
      ),
    );
    const attachments = await resolveAttachments(
      project,
      inputs.map((input) => input.attachments),
    );

    const created = await db.transaction(async (tx) => {
      const queries = createBoxBuildQueriesRepository(tx);
      await assertRoomFor(queries, project, inputs.length);

      let next = await queries.nextSortOrder(project.orgId, project.id);
      const rows = await queries.insertMany(
        inputs.map((input, i) => {
          const sortOrder = input.sortOrder ?? next;
          next = Math.max(next, sortOrder + 1);
          return {
            projectId: project.id,
            orgId: project.orgId,
            kind: 'question',
            title: input.title,
            detail: blankToNull(input.detail) ?? null,
            category: blankToNull(input.category) ?? null,
            section: input.section ?? null,
            boardIndex: input.boardIndex ?? null,
            targetPath: input.targetPath ?? null,
            responseKind: input.responseKind,
            isBlocking: input.isBlocking,
            sortOrder,
            attachments: attachments[i],
            status: 'open',
            createdByMembershipId: actor.membershipId,
            createdByOrgId: actor.orgId,
          };
        }),
      );
      await queries.insertEvents(
        rows.map((row) =>
          eventOf(row, 'raised', actor, {
            title: row.title,
            section: row.section,
            boardIndex: row.boardIndex,
            targetPath: row.targetPath,
            isBlocking: row.isBlocking,
          }),
        ),
      );
      return rows;
    });

    log.info(
      {
        projectId: project.id,
        customerOrgId: project.orgId,
        operatorOrgId: actor.orgId,
        count: created.length,
        blocking: created.filter((row) => row.isBlocking).length,
      },
      'boxbuild requirement questions raised',
    );

    const views = await repo.findViews(
      project.orgId,
      project.id,
      created.map((row) => row.id),
    );
    return views.map(toRequirementQuery);
  };

  /**
   * Edit a question, move a query (resolve / reopen / withdraw), leave a review note — any mix,
   * applied together under the row lock. Fields cannot be edited on a slot note (it is the
   * customer's own words) nor on a question that is withdrawn and stays so; an illegal move is
   * 409 BOXBUILD_QUERY_TRANSITION.
   */
  const patchQuery = async (
    ctx: OperatorQueryCtx,
    queryId: string,
    patch: RequirementQueryPatchInput,
  ): Promise<RequirementQuery> => {
    const { project, actor } = ctx;
    const { action, reviewNote, ...fields } = patch;
    const edited = Object.fromEntries(
      Object.entries(fields).filter(([, value]) => value !== undefined),
    ) as Partial<typeof fields>;
    const editedKeys = Object.keys(edited) as (keyof typeof fields)[];

    if (edited.attachments) {
      [edited.attachments] = await resolveAttachments(project, [edited.attachments]);
    }

    const moved = await db.transaction(async (tx) => {
      const queries = createBoxBuildQueriesRepository(tx);
      const row = await queries.lock(project.orgId, project.id, queryId);
      if (!row) throw createError(404, 'Query not found');

      const kind = row.kind as BoxBuildRequirementQueryKind;
      const status = row.status as BoxBuildRequirementQueryStatus;
      if (kind === 'slot_note' && editedKeys.length > 0) {
        throw createError(
          409,
          "A slot note is the customer's own words: it can only be resolved or reopened",
          { code: 'BOXBUILD_QUERY_TRANSITION' },
        );
      }

      const nextStatus = action ? nextQueryStatus(kind, status, action) : status;
      if (nextStatus === null) {
        throw createError(
          409,
          `Cannot ${action} a ${kind === 'slot_note' ? 'slot note' : 'question'} that is ${status}`,
          { code: 'BOXBUILD_QUERY_TRANSITION' },
        );
      }
      if (editedKeys.length > 0 && status === 'withdrawn' && nextStatus === 'withdrawn') {
        throw createError(409, 'This question is withdrawn. Reopen it to edit it', {
          code: 'BOXBUILD_QUERY_CLOSED',
        });
      }

      if (
        edited.section !== undefined ||
        edited.boardIndex !== undefined ||
        edited.targetPath !== undefined
      ) {
        assertQuestionAddress(
          project,
          {
            section: edited.section !== undefined ? edited.section : row.section,
            boardIndex:
              edited.boardIndex !== undefined ? edited.boardIndex : row.boardIndex,
            targetPath:
              edited.targetPath !== undefined ? edited.targetPath : row.targetPath,
          },
          'body',
        );
      }

      const now = new Date();
      const set: BoxBuildRequirementQueryPatch = {
        ...edited,
        detail: blankToNull(edited.detail),
        category: blankToNull(edited.category),
        updatedAt: now,
      };
      if (reviewNote !== undefined) set.reviewNote = blankToNull(reviewNote);
      if (action) {
        set.status = nextStatus;
        if (action === 'resolve') {
          set.resolvedAt = now;
          set.resolvedByMembershipId = actor.membershipId;
        }
        // Back in the customer's court: no longer resolved, but the earlier answer stays
        // visible beside the review note saying what is still missing.
        if (action === 'reopen') {
          set.resolvedAt = null;
          set.resolvedByMembershipId = null;
        }
      }
      await queries.update(row.id, set);

      const events: NewBoxBuildRequirementQueryEvent[] = [];
      const noteOnly = reviewNote !== undefined && !action;
      if (editedKeys.length > 0 || noteOnly) {
        const before = Object.fromEntries(
          editedKeys.map((key) => [key, row[key as keyof BoxBuildRequirementQueryRow]]),
        );
        events.push(
          eventOf(row, 'edited', actor, {
            before: noteOnly ? { ...before, reviewNote: row.reviewNote } : before,
            after: noteOnly ? { ...edited, reviewNote } : edited,
          }),
        );
      }
      if (action) {
        events.push(
          eventOf(row, QUERY_ACTION_EVENTS[action], actor, {
            from: status,
            to: nextStatus,
            reviewNote: reviewNote ?? null,
          }),
        );
      }
      await queries.insertEvents(events);
      return { from: status, to: nextStatus };
    });

    log.info(
      {
        projectId: project.id,
        customerOrgId: project.orgId,
        operatorOrgId: actor.orgId,
        queryId,
        action: action ?? null,
        from: moved.from,
        to: moved.to,
        editedFields: editedKeys,
      },
      'boxbuild requirement query updated',
    );

    return viewOf(project.orgId, project.id, queryId);
  };

  /** Delete a question outright, whatever its status. A slot note is the customer's and is a
   *  404 here; Elecbits resolves or reopens those instead. */
  const deleteQuery = async (ctx: OperatorQueryCtx, queryId: string): Promise<void> => {
    const { project, actor } = ctx;
    const removed = await db.transaction(async (tx) => {
      const queries = createBoxBuildQueriesRepository(tx);
      const row = await queries.lock(project.orgId, project.id, queryId);
      if (!row || row.kind !== 'question') throw createError(404, 'Question not found');
      await queries.remove(row.id);
      await queries.insertEvents([eventOf(row, 'deleted', actor, snapshotOf(row))]);
      return row;
    });

    log.info(
      {
        projectId: project.id,
        customerOrgId: project.orgId,
        operatorOrgId: actor.orgId,
        queryId,
        status: removed.status,
      },
      'boxbuild requirement question deleted',
    );
  };

  return {
    listForCustomer,
    answer,
    putSlotNote,
    deleteSlotNote,
    listForOperator,
    createQueries,
    patchQuery,
    deleteQuery,
  };
};

export type BoxBuildQueriesService = ReturnType<typeof createBoxBuildQueriesService>;
