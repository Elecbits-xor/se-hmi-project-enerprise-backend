import type { ProjectReferenceService } from '../project-references/index.js';
import createError from 'http-errors';
import {
  isBoxBuildRequirementsSubmitted,
  type BoxBuildEngagementMode,
} from '../../shared/constants/constants.js';
import {
  gerberFilesFrom,
  handledByFrom,
  sectionSchemaFor,
  sectionScope,
  type BoxBuildSectionKey,
  type BoxBuildSectionPayload,
  type BoxBuildSectionScope,
  type ComponentProcurementInput,
} from './boxbuild-sections/index.js';
import { referencedDocumentIds } from './boxbuild-sections/common.schema.js';
import {
  toBoxBuildProject,
  toBoxBuildSection,
  toBoxBuildSectionDetail,
  toBoxBuildVendorSpecSaveResult,
} from './boxbuild.dto.js';
import type { PoPiRepository } from '../po-pi/po-pi.repository.js';
import type { BoxBuildPhaseReader } from './boxbuild.production.service.js';
import type { BoxBuildProjectRow, BoxBuildRepository } from './boxbuild.repository.js';
import {
  isSectionInScope,
  isSourcingProject,
  sectionsInScope,
} from './boxbuild.scope.js';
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

/** One entry of the required-section list, and of `progress.missing`. */
interface SectionAddress {
  section: BoxBuildSectionKey;
  boardIndex: number | null;
}

/** The path a section of this scope is actually saved at, quoted back in the 400. */
const pathFor = (scope: BoxBuildSectionScope, section: string): string =>
  scope === 'board'
    ? `PATCH /projects/:projectId/boards/:boardIndex/sections/${section}`
    : `PATCH /projects/:projectId/sections/${section}`;

/** Where a vendor's copy of a section of this scope is saved, quoted back in the 409 a frozen
 *  section returns so the caller is told where the change now goes. */
const vendorSpecPathFor = (scope: BoxBuildSectionScope, section: string): string =>
  `${pathFor(scope, section)}/vendor-specs`;

const addressKey = (address: SectionAddress): string =>
  `${address.section}#${address.boardIndex ?? 'project'}`;

/**
 * Every section this project owes before it can be submitted, in the form's own order.
 *
 * For a MANUFACTURING project the arithmetic is `2 × boardsCount + firmwareBoardIndexes.length
 * + 5`, and it is derived here rather than written down anywhere: two of the three board
 * sections are owed for EVERY board, firmware only for the boards the customer opted in, and the
 * remaining five (component sourcing included) once each. A SOURCING project owes the same rows
 * for the sections it opened and nothing for the rest. Every input is server state, which is why
 * the count is computed here and not by the client.
 */
const requiredSections = (project: BoxBuildProjectRow): SectionAddress[] => {
  const required: SectionAddress[] = [];
  for (const section of sectionsInScope(project)) {
    if (sectionScope(section) === 'project') {
      required.push({ section, boardIndex: null });
      continue;
    }
    // The one section the customer can narrow. Creation selects every board; firmware
    // is owed only for the boards still in that selection.
    const boards =
      section === 'firmware'
        ? project.firmwareBoardIndexes
        : Array.from({ length: project.boardsCount }, (_, i) => i + 1);
    for (const boardIndex of boards) required.push({ section, boardIndex });
  }
  return required;
};

export const createBoxBuildService = (deps: {
  repo: BoxBuildRepository;
  /** Narrowed to the one read the section detail needs: has a vendor committed to this project,
   *  and which one. Everything else about PO/PI stays out of this service. */
  poPi: Pick<PoPiRepository, 'findActiveByProject'>;
  /** The dashboard phase and production lock the project response carries beside the stored
   *  phase, and the lock every customer edit checks first. */
  phases: Pick<BoxBuildPhaseReader, 'stateOf' | 'assertNotInProduction'>;
  /** The optional "link this to one of my projects" field on create (docs/43 §8). Only the
   *  two calls the create path needs — it neither lists nor removes. */
  references: Pick<ProjectReferenceService, 'assertTargetOwned' | 'addReference'>;
}) => {
  const { repo, poPi, phases, references } = deps;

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

  /**
   * Resolve the board this save is about, and refuse a scope mismatch.
   *
   * The scope comes from `sectionScope(section)` — never from which of the two routes was
   * hit. That is the whole point of splitting the paths: a per-board section arriving at
   * the project path is caught here with the right path named, rather than being written
   * as a project-level row that no board would ever read back.
   */
  const resolveBoardIndex = (
    project: BoxBuildProjectRow,
    section: BoxBuildSectionKey,
    requested: number | null,
    /**
     * Whether an unselected firmware board is refused. Writes enforce it; reads do not —
     * a board deselected after its firmware was saved has no row left to fetch anyway, so
     * the lookup's own 404 is a better answer than a 409 about a selection the caller was
     * not trying to change.
     */
    enforceFirmwareSelection = true,
  ): number | null => {
    const scope = sectionScope(section);

    if (scope === 'project') {
      if (requested !== null) {
        throw createError(
          400,
          `Section "${section}" describes the whole product, not a board. Save it at ${pathFor('project', section)}`,
        );
      }
      return null;
    }

    if (requested === null) {
      throw createError(
        400,
        `Section "${section}" is filled once per board. Save it at ${pathFor('board', section)}`,
      );
    }

    if (
      !Number.isInteger(requested) ||
      requested < 1 ||
      requested > project.boardsCount
    ) {
      throw createError(
        400,
        `boardIndex must be an integer between 1 and ${project.boardsCount} — this project has boardsCount ${project.boardsCount}`,
      );
    }

    // Firmware is the exception among the board sections: the board must have been opted
    // in first, because a board with no MCU has no firmware form to fill.
    if (
      enforceFirmwareSelection &&
      section === 'firmware' &&
      !project.firmwareBoardIndexes.includes(requested)
    ) {
      throw createError(
        409,
        `Board ${requested} is not selected for firmware. Update the selection at PUT /projects/${project.id}/firmware-boards first`,
      );
    }

    return requested;
  };

  /**
   * Validate a section payload against its own schema.
   *
   * Done here rather than by `validateBody` on the route, which every other endpoint in
   * this repo uses: the schema is chosen by the `:section` path parameter, and middleware
   * is built before the request exists. `upload.controller.ts` resolves `:fileType` by
   * hand for the same reason. The message is shaped exactly as validateBody's so a client
   * cannot tell the two apart.
   */
  const parseSectionData = (
    section: BoxBuildSectionKey,
    body: unknown,
  ): BoxBuildSectionPayload => {
    const result = sectionSchemaFor(section).safeParse(body);
    if (!result.success) {
      const message = result.error.issues
        .map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`)
        .join('; ');
      throw createError(400, message || `Invalid payload for section "${section}"`);
    }
    return result.data;
  };

  const createProject = async (
    input: CreateBoxBuildProjectInput,
    ctx: { orgId: string; membershipId: string },
  ) => {
    /*
     * Checked BEFORE anything is written. Naming a project you do not own is the only realistic
     * way this part fails, and catching it here means the caller gets a 404 rather than a
     * project they did not ask for carrying no link (docs/43 §8).
     */
    if (input.referencedProjectId) {
      await references.assertTargetOwned({ orgId: ctx.orgId }, input.referencedProjectId);
    }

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

    /*
     * The optional link, now that the project it hangs off exists.
     *
     * Not inside the creating transaction — the repository opens and closes its own, and there
     * is no service-level one to join without reshaping this service. Having validated the
     * target above, the only thing left that can fail here is the database.
     *
     * Deliberately not swallowed: this is something the caller asked for in their payload, so
     * failing quietly would hand them a project and silently drop half the request.
     */
    if (input.referencedProjectId) {
      await references.addReference(
        { orgId: ctx.orgId, membershipId: ctx.membershipId },
        { projectId: row.id, referencedProjectId: input.referencedProjectId },
      );
    }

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

    const present = new Set(
      rows.map((row) =>
        addressKey({
          section: row.section as BoxBuildSectionKey,
          boardIndex: row.boardIndex,
        }),
      ),
    );
    const required = requiredSections(project);
    const missing = required.filter((address) => !present.has(addressKey(address)));

    return {
      sections: rows.map(toBoxBuildSection),
      progress: {
        boardsCount: project.boardsCount,
        firmwareBoardIndexes: project.firmwareBoardIndexes,
        required: required.length,
        completed: required.length - missing.length,
        missing,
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
   * Every file the payload names must be this org's own document, filed under its customer
   * face. The save places each one on the project with a self-share, and that share is what lets
   * the vendors quoting the project open it — so a reference to a file the customer does not own
   * is refused here rather than shared onward. Returns the ids, for the share.
   */
  const assertOwnedDocuments = async (
    orgId: string,
    data: BoxBuildSectionPayload,
  ): Promise<string[]> => {
    const documentIds = referencedDocumentIds(data);
    const owned = await repo.findOwnedDocumentIds(orgId, documentIds);
    const missing = documentIds.filter((id) => !owned.has(id));
    if (missing.length > 0) {
      throw createError(
        400,
        `${missing.length} attached file(s) are not among this organization's documents`,
        { code: 'BOXBUILD_FILE_NOT_FOUND', details: { missing } },
      );
    }
    return documentIds;
  };

  const saveSection = async (input: {
    orgId: string;
    projectId: string;
    section: BoxBuildSectionKey;
    boardIndex: number | null;
    body: unknown;
    membershipId: string;
  }): Promise<BoxBuildSection> => {
    const project = await loadProject(input.orgId, input.projectId);
    await phases.assertNotInProduction(input.orgId, input.projectId);

    const boardIndex = resolveBoardIndex(project, input.section, input.boardIndex);

    // A sourcing project buys only the stages it opened; a row for any other would be owed by
    // nobody yet still submitted, reviewed and gated on. Open the stage first.
    if (!isSectionInScope(project, input.section)) {
      throw createError(
        409,
        `"${input.section}" is not one of this sourcing project's stages. Add it at POST /projects/:projectId/sourcing-sections before saving it`,
        { code: 'BOXBUILD_SECTION_NOT_SOURCED' },
      );
    }

    // Submitting freezes the ORIGINAL spec. Every vendor was handed the same one and quoted
    // against it, so it must not move under any of them; what a vendor asks for after that is
    // answered with a copy for that vendor alone, saved at the path named below.
    if (isBoxBuildRequirementsSubmitted(project.phase)) {
      throw createError(
        409,
        `Requirements have been submitted and this section can no longer be edited directly. To answer a vendor's change request, save that vendor's copy at ${vendorSpecPathFor(sectionScope(input.section), input.section)}`,
        { code: 'BOXBUILD_SECTION_FROZEN' },
      );
    }

    const data = parseSectionData(input.section, input.body);

    const documentIds = await assertOwnedDocuments(input.orgId, data);

    const row = await repo.upsertSection({
      projectId: project.id,
      orgId: input.orgId,
      section: input.section,
      boardIndex,
      // Lifted out of the payload into its own column so "which stages is this customer
      // handling themselves" is a query rather than a scan of jsonb. Every section carries
      // `stageHandledBy`; the mapping to the stored value is in common.schema.ts.
      handledBy: handledByFrom(data.stageHandledBy),
      data,
      membershipId: input.membershipId,
      // Component Sourcing owns the BOM pairs. Mirroring them onto the project row in
      // the same write is what lets GET project return them without joining the section.
      bomSets:
        input.section === 'componentProcurement'
          ? ((data as ComponentProcurementInput).bomSets ?? [])
          : undefined,
      documentIds,
    });

    return toBoxBuildSection(row);
  };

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
    const documentIds = await assertOwnedDocuments(input.orgId, data);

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
    const present = new Set(
      rows.map((row) =>
        addressKey({
          section: row.section as BoxBuildSectionKey,
          boardIndex: row.boardIndex,
        }),
      ),
    );
    const missing = requiredSections(project).filter(
      (address) => !present.has(addressKey(address)),
    );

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
    saveVendorSpec,
    listFirmwareBoards,
    replaceFirmwareBoards,
    setEngagementMode,
    addSourcingSection,
    submitRequirements,
  };
};

export type BoxBuildService = ReturnType<typeof createBoxBuildService>;
