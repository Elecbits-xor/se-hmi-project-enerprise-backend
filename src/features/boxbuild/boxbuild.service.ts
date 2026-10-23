import createError from 'http-errors';
import type { DbClient } from '../../db/client.js';
import {
  isBoxBuildRequirementsSubmitted,
  type BoxBuildEngagementMode,
} from '../../shared/constants/constants.js';
import {
  gerberFilesFrom,
  handledByFrom,
  type BoxBuildSectionKey,
  type FileRef,
} from './boxbuild-sections/index.js';
import {
  attachFilesAtPath,
  isSectionFilePath,
  removeFileAtPath,
  sectionFilePaths,
  type SectionFileEdit,
} from './boxbuild-sections/section-file-paths.js';
import {
  toBoxBuildProject,
  toBoxBuildSection,
  toBoxBuildSectionDetail,
  toBoxBuildVendorSpecSaveResult,
} from './boxbuild.dto.js';
import type { PoPiRepository } from '../po-pi/po-pi.repository.js';
import type { BoxBuildPhaseReader } from './boxbuild.production.service.js';
import type { BoxBuildQueriesRepository } from './boxbuild.queries.repository.js';
import {
  createBoxBuildRepository,
  type BoxBuildProjectRow,
  type BoxBuildRepository,
} from './boxbuild.repository.js';
import { isSourcingProject, sectionProgress, sectionsInScope } from './boxbuild.scope.js';
import {
  assertSectionInScope,
  assertSectionNotFrozen,
  createSectionWriter,
  parseSectionData,
  resolveBoardIndex,
} from './boxbuild.section-write.js';
import type {
  BoxBuildFirmwareBoardChoices,
  BoxBuildFirmwareBoards,
  BoxBuildProject,
  OwnBoxBuildProject,
  BoxBuildSection,
  BoxBuildSectionDetail,
  BoxBuildSectionList,
  BoxBuildVendorSpecSaveResult,
  CreateBoxBuildProjectInput,
} from './boxbuild.schema.js';

/** Which section, which board, and who is writing — the address of an edit to one section. */
interface SectionWriteTarget {
  orgId: string;
  projectId: string;
  section: BoxBuildSectionKey;
  boardIndex: number | null;
  membershipId: string;
}

export const createBoxBuildService = (deps: {
  /** For the partial section edits (a checklist file attach or remove), which read the stored
   *  payload under a row lock and write it back on the same transaction. */
  db: DbClient;
  repo: BoxBuildRepository;
  /** Narrowed to the one read the section detail needs: has a vendor committed to this project,
   *  and which one. Everything else about PO/PI stays out of this service. */
  poPi: Pick<PoPiRepository, 'findActiveByProject'>;
  /** The dashboard phase and production lock the project response carries beside the stored
   *  phase, and the lock every customer edit checks first. */
  phases: Pick<BoxBuildPhaseReader, 'stateOf' | 'assertNotInProduction'>;
  /** Elecbits' blocking questions still waiting on the customer, which hold the submit back. */
  queries: Pick<BoxBuildQueriesRepository, 'listOpenBlocking'>;
}) => {
  const { db, repo, poPi, phases, queries } = deps;
  const writer = createSectionWriter({ repo });

  // The customer block every project response carries. A project row that exists always has
  // one, so a miss means the row was deleted between the two reads.
  const customerOf = async (projectId: string) => {
    const customer = await repo.findCustomer(projectId);
    if (!customer) throw createError(404, 'Project not found');
    return customer;
  };

  /**
   * The project every handler below starts from, loaded ONCE per request and passed down.
   * `boardsCount`, `firmwareBoardIndexes` and `phase` are each needed by two or three
   * checks on a single save, and re-reading the row per check would be three round-trips
   * to answer one question.
   *
   * 404, never 403, when the project belongs to another org: a caller who cannot see a
   * resource should not learn that it exists.
   */
  const loadProject = async (
    orgId: string,
    projectId: string,
  ): Promise<BoxBuildProjectRow> => {
    const project = await repo.findById(orgId, projectId);
    if (!project) throw createError(404, 'Project not found');
    return project;
  };

  /** Requirement gathering is closed once submitted. The gate for the writes that change the
   *  SHAPE of the form (the firmware selection, the submit itself). */
  const assertOpen = (project: BoxBuildProjectRow): void => {
    if (isBoxBuildRequirementsSubmitted(project.phase)) {
      throw createError(
        409,
        'Requirements have already been submitted for this project and can no longer be changed',
      );
    }
  };

  const createProject = async (
    input: CreateBoxBuildProjectInput,
    ctx: { orgId: string; membershipId: string },
  ) => {
    const row = await repo.create({
      orgId: ctx.orgId,
      createdByMembershipId: ctx.membershipId,
      projectName: input.projectName,
      boardsCount: input.boardsCount,
      // Every board starts opted into firmware. The picker is how the customer
      // removes boards that have no microcontroller; an empty selection is that
      // choice, not the starting state.
      firmwareBoardIndexes: Array.from({ length: input.boardsCount }, (_, i) => i + 1),
      totalUnits: input.totalUnits,
      description: input.description,
      industry: input.industry,
      production: input.production,
      preferredPaymentTerms: input.preferredPaymentTerms,
      estimatedTimeline: input.estimatedTimeline,
      referenceLinks: input.referenceLinks,
      contactPerson: input.contactPerson,
      phone: input.phone,
      email: input.email,
    });

    // A project just created has no quote, production or hold to derive anything else from.
    return toBoxBuildProject(row, 'PROJECT_CREATED', false, await customerOf(row.id));
  };

  const getProject = async (orgId: string, id: string): Promise<BoxBuildProject> => {
    const [row, state] = await Promise.all([
      loadProject(orgId, id),
      phases.stateOf(orgId, id),
    ]);
    return toBoxBuildProject(
      row,
      state.dashboardPhase,
      state.isProductionLocked,
      await customerOf(row.id),
    );
  };

  /**
   * The project as its OWNER reads it: `getProject` plus where it was copied from. Only the
   * customer tree's GET calls this — the vendor RFQ view reuses `getProject`.
   */
  const getOwnProject = async (
    orgId: string,
    id: string,
  ): Promise<OwnBoxBuildProject> => ({
    ...(await getProject(orgId, id)),
    origin: await repo.findOrigin(id, orgId),
  });

  /**
   * Every saved section plus how much of the form is left. The two travel together because
   * they answer one question — "what does this project still owe?" — and splitting them
   * would make the client recompute a total that depends on state only the server holds.
   */
  const listSections = async (
    orgId: string,
    projectId: string,
  ): Promise<BoxBuildSectionList> => {
    const project = await loadProject(orgId, projectId);
    const rows = await repo.listSections(orgId, projectId);

    return {
      sections: rows.map(toBoxBuildSection),
      progress: {
        boardsCount: project.boardsCount,
        firmwareBoardIndexes: project.firmwareBoardIndexes,
        ...sectionProgress(project, rows),
      },
    };
  };

  /**
   * The vendor whose spec this project is now built to, or null while nobody is committed.
   *
   * The commitment is the vendor ACCEPTING the PO, not the PO being raised: until it answers, the
   * customer is still looking at a proposal it may reject, and the original remains the honest
   * answer. The terminal statuses are already excluded by `findActiveByProject`, so a rejected PO
   * puts the read back on the original of its own accord.
   *
   * Short-circuited on phase: an agreement needs an accepted quote, which needs a forward, which
   * needs the RFQ — so before submission this read could only ever come back empty, and a draft
   * project's section GET should not pay for it.
   */
  const committedVendorOrgId = async (
    project: BoxBuildProjectRow,
  ): Promise<string | null> => {
    if (!isBoxBuildRequirementsSubmitted(project.phase)) return null;
    const agreement = await poPi.findActiveByProject(project.id);
    if (!agreement || agreement.status === 'po_issued') return null;
    return agreement.vendorOrgId;
  };

  /**
   * One section, as the party building it reads it.
   *
   * Once a vendor has accepted the PO the spec of record is THAT vendor's — its own copy of a
   * section the customer changed in answer to one of its change requests, the original everywhere
   * else. Continuing to serve the original here would show the customer a spec nobody is building,
   * on the one screen they go to to check what was agreed. `specSource` says which they got, so
   * the difference is visible rather than silent.
   */
  const getSection = async (
    orgId: string,
    projectId: string,
    section: BoxBuildSectionKey,
    boardIndex: number | null,
  ): Promise<BoxBuildSectionDetail> => {
    const project = await loadProject(orgId, projectId);
    const resolved = resolveBoardIndex(project, section, boardIndex, false);

    const vendorOrgId = await committedVendorOrgId(project);
    const row = vendorOrgId
      ? await repo.findEffectiveSection(orgId, projectId, section, resolved, vendorOrgId)
      : await repo.findSection(orgId, projectId, section, resolved);
    if (!row) throw createError(404, 'Section not saved yet');

    return toBoxBuildSectionDetail(row, vendorOrgId);
  };

  /**
   * Load the project and run, in order, every check a direct write to a section's ORIGINAL
   * payload must pass: not in production, the board scope, the sourcing scope, not frozen by
   * submission. The form's save and the checklist's file attach/remove share it, so a file
   * added from a card is refused in exactly the cases the form itself would be.
   */
  const loadWritableSection = async (
    target: Omit<SectionWriteTarget, 'membershipId'>,
  ): Promise<{ project: BoxBuildProjectRow; boardIndex: number | null }> => {
    const project = await loadProject(target.orgId, target.projectId);
    await phases.assertNotInProduction(target.orgId, target.projectId);

    const boardIndex = resolveBoardIndex(project, target.section, target.boardIndex);
    assertSectionInScope(project, target.section);
    assertSectionNotFrozen(project, target.section);
    return { project, boardIndex };
  };

  const saveSection = async (
    input: SectionWriteTarget & { body: unknown },
  ): Promise<BoxBuildSection> => {
    const { project, boardIndex } = await loadWritableSection(input);

    const row = await writer.write({
      projectId: project.id,
      orgId: input.orgId,
      section: input.section,
      boardIndex,
      body: input.body,
      membershipId: input.membershipId,
    });

    return toBoxBuildSection(row);
  };

  /**
   * Change one file slot of a SAVED section without the form: read the stored payload under a
   * row lock, apply `edit` to a copy, and write the result back through the form's own save
   * path — schema, ownership check, version bump, document shares — on the same transaction.
   * The client never sends a payload here, so it cannot overwrite fields it did not mean to
   * touch; and the lock means two cards attaching files at once cannot drop each other's.
   *
   * 404 `BOXBUILD_SECTION_NOT_SAVED` when the section has no row yet: a slot cannot be filled on
   * a form that does not exist, and inventing the rest of it here would let one file stand in
   * for a stage the customer never described. The client sends them to the form instead.
   */
  const editSectionFiles = async (
    target: SectionWriteTarget & { path: string },
    edit: (data: unknown) => SectionFileEdit,
  ): Promise<BoxBuildSection> => {
    const { project, boardIndex } = await loadWritableSection(target);

    if (!isSectionFilePath(target.section, target.path)) {
      throw createError(
        400,
        `"${target.path}" is not a file slot of ${target.section}. Use one of: ${sectionFilePaths(target.section).join(', ')}`,
        {
          code: 'BOXBUILD_FILE_PATH_INVALID',
          details: { allowed: sectionFilePaths(target.section) },
        },
      );
    }

    const row = await db.transaction(async (tx) => {
      const sections = createBoxBuildRepository(tx);
      const current = await sections.lockSection(
        target.orgId,
        project.id,
        target.section,
        boardIndex,
      );
      if (!current) {
        throw createError(
          404,
          'Section not saved yet. Fill in the form for this stage before attaching files to it',
          { code: 'BOXBUILD_SECTION_NOT_SAVED' },
        );
      }

      const result = edit(current.data);
      if (!result.ok) {
        throw createError(400, result.reason, { code: 'BOXBUILD_FILE_PATH_INVALID' });
      }
      // Already the way the caller wants it: no write, so no version bump for nothing.
      if (!result.changed) return current;

      return createSectionWriter({ repo: sections }).write({
        projectId: project.id,
        orgId: target.orgId,
        section: target.section,
        boardIndex,
        body: result.data,
        membershipId: target.membershipId,
      });
    });

    return toBoxBuildSection(row);
  };

  /** Append files to one slot of a saved section (a single-file slot is replaced). */
  const attachSectionFiles = async (
    input: SectionWriteTarget & { path: string; files: FileRef[] },
  ): Promise<BoxBuildSection> =>
    editSectionFiles(input, (data) =>
      attachFilesAtPath(input.section, data, input.path, input.files),
    );

  /** Take one document out of one slot of a saved section, and out of that slot's mirror. */
  const removeSectionFile = async (
    input: SectionWriteTarget & { path: string; documentId: string },
  ): Promise<BoxBuildSection> =>
    editSectionFiles(input, (data) =>
      removeFileAtPath(input.section, data, input.path, input.documentId),
    );

  /**
   * Answer ONE vendor's change request: save the customer's edit as that vendor's own copy of the
   * section, leaving the original — and every other vendor's spec, verdict and quote — alone.
   *
   * The rules live here and are applied by the repository inside its transaction, under the
   * project's commercial lock, so each is checked against committed state:
   *
   *  - Money outranks a request for changes. An accepted quote, or a live PO/PI, means a price
   *    was agreed against a spec; `PO_PI_ACTIVE` wins when both apply, as it has no way out.
   *  - Only a vendor that is asking (`changes_requested` / `rejected`) gets a copy — nobody's spec
   *    changes unprompted.
   *  - Saving pulls back that vendor's forwarded quote, since it was priced against the old spec,
   *    and only an owner may do that: it discards work the vendor already sent. A member may
   *    still edit freely until the vendor has forwarded.
   */
  const saveVendorSpec = async (input: {
    orgId: string;
    projectId: string;
    section: BoxBuildSectionKey;
    boardIndex: number | null;
    vendorOrgId: string;
    body: unknown;
    membershipId: string;
    callerIsOwner: boolean;
  }): Promise<BoxBuildVendorSpecSaveResult> => {
    const project = await loadProject(input.orgId, input.projectId);
    await phases.assertNotInProduction(input.orgId, input.projectId);

    if (!isBoxBuildRequirementsSubmitted(project.phase)) {
      throw createError(
        409,
        'Requirements have not been submitted yet. Until they are, edit the section directly',
        { code: 'BOXBUILD_REQUIREMENTS_NOT_SUBMITTED' },
      );
    }

    const boardIndex = resolveBoardIndex(project, input.section, input.boardIndex);
    const data = parseSectionData(input.section, input.body);
    const documentIds = await writer.assertOwnedDocuments(input.orgId, data);

    const original = await repo.findSection(
      input.orgId,
      project.id,
      input.section,
      boardIndex,
    );
    if (!original) throw createError(404, 'Section not saved yet');

    const saved = await repo.saveVendorSpecs(
      {
        projectId: project.id,
        orgId: input.orgId,
        sectionId: original.id,
        vendorOrgId: input.vendorOrgId,
        handledBy: handledByFrom(data.stageHandledBy),
        data,
        membershipId: input.membershipId,
        documentIds,
      },
      {
        assertNotLocked: ({ hasActiveAgreement, quoteAccepted }) => {
          if (hasActiveAgreement) {
            throw createError(
              409,
              'A PO/PI is in progress for this project; the requirements it was raised against can no longer be changed',
              { code: 'PO_PI_ACTIVE' },
            );
          }
          if (quoteAccepted) {
            throw createError(
              409,
              'You have accepted a quote for this project; clear the acceptance before changing the requirements it was priced against',
              { code: 'BOXBUILD_QUOTE_ACCEPTED_LOCKED' },
            );
          }
        },
        assertVendorAsking: (status) => {
          if (status !== 'changes_requested' && status !== 'rejected') {
            throw createError(
              400,
              'This vendor has not asked for changes to this section, so there is nothing to answer',
              { code: 'BOXBUILD_VENDOR_NOT_ASKING' },
            );
          }
        },
        assertMayWithdraw: (hadLiveForward) => {
          if (hadLiveForward && !input.callerIsOwner) {
            throw createError(
              409,
              'This vendor has forwarded a quote against the current requirements. Changing them withdraws it, which only an owner can do',
              { code: 'BOXBUILD_FORWARD_LOCKED' },
            );
          }
        },
      },
    );
    // The original was deleted between the read above and the transaction (firmware board
    // deselected) — the same answer as never having been saved.
    if (!saved) throw createError(404, 'Section not saved yet');

    return toBoxBuildVendorSpecSaveResult(
      {
        projectId: project.id,
        section: input.section,
        boardIndex,
        vendorOrgId: input.vendorOrgId,
      },
      saved,
    );
  };

  /**
   * The firmware board picker: every board, its current opt-in state, and the Gerber the
   * customer uploaded for it on the pcbFabrication form.
   *
   * Assembled here rather than left to the client, even though `GET .../sections` already
   * returns the fabrication rows, because answering it from there means knowing which of
   * two payload shapes a row uses and where each hides its Gerber. That is exactly the
   * knowledge `gerberFilesFrom` exists to keep in one place; re-deriving it in the UI
   * would put a second copy in a codebase that cannot see the schema.
   *
   * Every board 1..boardsCount appears, selected or not, fab form filled or not. The
   * picker is how firmware gets chosen, so a board missing from it is a board the
   * customer cannot opt in — and "you did not fill the fabrication form yet" is a thing
   * to show beside a checkbox, not a reason to withhold one.
   */
  const listFirmwareBoards = async (
    orgId: string,
    projectId: string,
  ): Promise<BoxBuildFirmwareBoardChoices> => {
    const project = await loadProject(orgId, projectId);
    const rows = await repo.listBoardSections(orgId, projectId, 'pcbFabrication');

    const fabByBoard = new Map(
      rows
        .filter((row) => row.boardIndex !== null)
        .map((row) => [row.boardIndex as number, row]),
    );
    const selected = new Set(project.firmwareBoardIndexes);

    return {
      projectId: project.id,
      boardsCount: project.boardsCount,
      firmwareBoardIndexes: project.firmwareBoardIndexes,
      boards: Array.from({ length: project.boardsCount }, (_, i) => {
        const boardIndex = i + 1;
        const fabrication = fabByBoard.get(boardIndex);
        return {
          boardIndex,
          selected: selected.has(boardIndex),
          pcbFabricationSaved: fabrication !== undefined,
          gerberFiles: fabrication ? gerberFilesFrom(fabrication.data) : [],
        };
      }),
    };
  };

  /**
   * Replace the set of boards that carry firmware. Wholesale, not a patch — it is the
   * multi-select the customer is looking at, and there is no "add one board" gesture in
   * the UI to model.
   */
  const replaceFirmwareBoards = async (
    orgId: string,
    projectId: string,
    boardIndexes: number[],
  ): Promise<BoxBuildFirmwareBoards> => {
    const project = await loadProject(orgId, projectId);
    await phases.assertNotInProduction(orgId, projectId);
    assertOpen(project);

    // The schema bounded these at the hard ceiling of 4; only here is the project's own
    // `boardsCount` known, so this is where the real bound is applied.
    const outOfRange = boardIndexes.filter((index) => index > project.boardsCount);
    if (outOfRange.length > 0) {
      throw createError(
        400,
        `boardIndexes must be between 1 and ${project.boardsCount} — this project has boardsCount ${project.boardsCount}; got ${outOfRange.join(', ')}`,
      );
    }

    const { project: updated, deletedBoardIndexes } = await repo.replaceFirmwareSelection(
      orgId,
      projectId,
      boardIndexes,
    );

    return {
      projectId: updated.id,
      boardsCount: updated.boardsCount,
      firmwareBoardIndexes: updated.firmwareBoardIndexes,
      deletedBoardIndexes,
    };
  };

  /**
   * Sourcing or manufacturing — the question asked once after creation. Answerable until
   * submission, since nothing is owed, priced or reviewed against the scope before then.
   */
  const setEngagementMode = async (
    orgId: string,
    projectId: string,
    mode: BoxBuildEngagementMode,
  ): Promise<BoxBuildProject> => {
    const project = await loadProject(orgId, projectId);
    await phases.assertNotInProduction(orgId, projectId);
    assertOpen(project);

    const updated = await repo.setEngagementMode(orgId, projectId, mode);
    if (!updated) {
      throw createError(409, 'Requirements have already been submitted for this project');
    }
    return toBoxBuildProject(
      updated,
      'PROJECT_CREATED',
      false,
      await customerOf(updated.id),
    );
  };

  /**
   * Open one more stage on a sourcing project ("Create stage"). Adding a stage already open is
   * not an error — it answers with the project as it stands, so a double click is harmless.
   * There is no removal: a stage the customer has started filling in is work, and nothing on
   * the screen offers to throw it away.
   */
  const addSourcingSection = async (
    orgId: string,
    projectId: string,
    section: BoxBuildSectionKey,
  ): Promise<BoxBuildProject> => {
    const project = await loadProject(orgId, projectId);
    await phases.assertNotInProduction(orgId, projectId);
    assertOpen(project);
    if (!isSourcingProject(project)) {
      throw createError(
        409,
        'Stages can only be added to a sourcing project. Set engagementMode to SOURCING first',
        { code: 'BOXBUILD_NOT_SOURCING' },
      );
    }

    const updated = await repo.addSourcingSection(orgId, projectId, section);
    if (!updated) {
      throw createError(409, 'Requirements have already been submitted for this project');
    }
    return toBoxBuildProject(
      updated,
      'PROJECT_CREATED',
      false,
      await customerOf(updated.id),
    );
  };

  const submitRequirements = async (
    orgId: string,
    projectId: string,
    ndaRequired: boolean,
    membershipId: string,
  ): Promise<BoxBuildProject> => {
    const project = await loadProject(orgId, projectId);
    await phases.assertNotInProduction(orgId, projectId);
    assertOpen(project);

    // A sourcing project with no stage has nothing to send a vendor; the empty required list
    // below would otherwise wave it through.
    const isSourcing = isSourcingProject(project);
    if (isSourcing && sectionsInScope(project).length === 0) {
      throw createError(400, 'Add at least one stage before submitting', {
        code: 'BOXBUILD_SOURCING_EMPTY',
      });
    }

    const rows = await repo.listSections(orgId, projectId);
    const { missing } = sectionProgress(project, rows);

    if (missing.length > 0) {
      const summary = missing
        .map((m) =>
          m.boardIndex === null ? m.section : `${m.section} (board ${m.boardIndex})`,
        )
        .join(', ');
      // `details` rides on the http-error and is surfaced by the central errorHandler, so
      // the caller gets the same `{ section, boardIndex }` shape `progress.missing` uses
      // and does not have to parse the sentence above to find out what to fill in.
      throw createError(
        400,
        `Cannot submit — ${missing.length} section(s) missing: ${summary}`,
        {
          details: { missing },
        },
      );
    }

    // Elecbits' blocking gap questions hold the submit back until the customer has answered
    // them: a requirement set with a known hole in it is not one vendors should quote. Only
    // `open` blocks — an answered question is Elecbits' to review, not the customer's to wait
    // on. Checked before the submit transaction rather than inside it, so a question raised in
    // the instant between the two can slip past; it then simply stays open, answerable on the
    // submitted project, which is no worse than having been raised a moment later.
    const open = await queries.listOpenBlocking(orgId, projectId);
    if (open.length > 0) {
      throw createError(
        409,
        `Cannot submit — ${open.length} question(s) from Elecbits still need an answer`,
        { code: 'BOXBUILD_QUERIES_OPEN', details: { open } },
      );
    }

    // Also opens the RFQ: elecbits becomes a recipient inside this same transaction, so the
    // project reaches the default vendor's inbox the moment the phase moves.
    const updated = await repo.submitRequirements(
      orgId,
      projectId,
      ndaRequired,
      membershipId,
      isSourcing ? sectionsInScope(project) : undefined,
    );
    // Lost the race: another request submitted between the check above and the update, and
    // its `phase = 'PROJECT_CREATED'` predicate matched no rows for us.
    if (!updated) {
      throw createError(409, 'Requirements have already been submitted for this project');
    }
    // Nothing past submission can exist yet: offers are only accepted from a submitted project.
    return toBoxBuildProject(
      updated,
      'REQUIREMENTS_SUBMITTED',
      false,
      await customerOf(updated.id),
    );
  };

  return {
    createProject,
    getProject,
    getOwnProject,
    listSections,
    getSection,
    saveSection,
    attachSectionFiles,
    removeSectionFile,
    saveVendorSpec,
    listFirmwareBoards,
    replaceFirmwareBoards,
    setEngagementMode,
    addSourcingSection,
    submitRequirements,
  };
};

export type BoxBuildService = ReturnType<typeof createBoxBuildService>;
