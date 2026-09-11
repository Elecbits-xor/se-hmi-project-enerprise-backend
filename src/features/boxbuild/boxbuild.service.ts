import createError from 'http-errors';
import {
  BOXBUILD_SECTIONS,
  gerberFilesFrom,
  handledByFrom,
  sectionSchemaFor,
  sectionScope,
  type BoxBuildSectionKey,
  type BoxBuildSectionPayload,
  type BoxBuildSectionScope,
} from './boxbuild-sections/index.js';
import {
  toBoxBuildProject,
  toBoxBuildProjectBoms,
  toBoxBuildSection,
} from './boxbuild.dto.js';
import type { BoxBuildProjectRow, BoxBuildRepository } from './boxbuild.repository.js';
import type {
  BoxBuildBomsInput,
  BoxBuildFirmwareBoardChoices,
  BoxBuildFirmwareBoards,
  BoxBuildProject,
  BoxBuildProjectBoms,
  BoxBuildSection,
  BoxBuildSectionList,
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

const addressKey = (address: SectionAddress): string =>
  `${address.section}#${address.boardIndex ?? 'project'}`;

/**
 * Every section this project owes before it can be submitted, in the form's own order.
 *
 * The arithmetic is `3 × boardsCount + firmwareBoardIndexes.length + 4`, and it is derived
 * here rather than written down anywhere: three of the four board sections are owed for
 * EVERY board, firmware only for the boards the customer opted in, and the remaining four
 * once each. Both inputs are server state, which is why the count is computed here and not
 * by the client.
 */
const requiredSections = (project: BoxBuildProjectRow): SectionAddress[] => {
  const required: SectionAddress[] = [];
  for (const section of BOXBUILD_SECTIONS) {
    if (sectionScope(section) === 'project') {
      required.push({ section, boardIndex: null });
      continue;
    }
    // The one opt-in section: a product may have three passive boards and one MCU, so
    // firmware is owed for the selected boards only — never for all of them.
    const boards =
      section === 'firmware'
        ? project.firmwareBoardIndexes
        : Array.from({ length: project.boardsCount }, (_, i) => i + 1);
    for (const boardIndex of boards) required.push({ section, boardIndex });
  }
  return required;
};

export const createBoxBuildService = (deps: { repo: BoxBuildRepository }) => {
  const { repo } = deps;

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

  /** Requirement gathering is closed once submitted; every write below goes through this. */
  const assertOpen = (project: BoxBuildProjectRow): void => {
    if (project.phase === 'REQUIREMENTS_SUBMITTED') {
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
    const row = await repo.create({
      orgId: ctx.orgId,
      createdByMembershipId: ctx.membershipId,
      projectName: input.projectName,
      boardsCount: input.boardsCount,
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
      ndaRequired: input.ndaRequired,
    });

    return toBoxBuildProject(row);
  };

  const getProject = async (orgId: string, id: string): Promise<BoxBuildProject> =>
    toBoxBuildProject(await loadProject(orgId, id));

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

  const getSection = async (
    orgId: string,
    projectId: string,
    section: BoxBuildSectionKey,
    boardIndex: number | null,
  ): Promise<BoxBuildSection> => {
    const project = await loadProject(orgId, projectId);
    const resolved = resolveBoardIndex(project, section, boardIndex, false);
    const row = await repo.findSection(orgId, projectId, section, resolved);
    if (!row) throw createError(404, 'Section not saved yet');
    return toBoxBuildSection(row);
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
    assertOpen(project);

    const boardIndex = resolveBoardIndex(project, input.section, input.boardIndex);
    const data = parseSectionData(input.section, input.body);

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
    });

    return toBoxBuildSection(row);
  };

  /**
   * Replace the project's BOMs — one electronics BOM and one electro-mechanical BOM for
   * the whole product, however many boards it has.
   *
   * Project state, not section state, so it goes through `assertOpen` like every other
   * write here but touches no `boxbuild_sections` row. Nothing gates submission on it:
   * `fileRefList()` has always defaulted to `[]`, so an empty dropzone was a valid save
   * when these lists lived inside `componentProcurement`, and moving them must not
   * quietly turn a BOM upload into a new precondition for submitting.
   */
  const updateBoms = async (
    orgId: string,
    projectId: string,
    boms: BoxBuildBomsInput,
  ): Promise<BoxBuildProjectBoms> => {
    const project = await loadProject(orgId, projectId);
    assertOpen(project);

    const updated = await repo.updateBoms(orgId, projectId, boms);
    // `loadProject` just proved the row exists and this org owns it, so an update that
    // matched nothing means the project was deleted between the two statements.
    if (!updated) throw createError(404, 'Project not found');

    return toBoxBuildProjectBoms(updated);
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

  const submitRequirements = async (
    orgId: string,
    projectId: string,
    ndaRequired: boolean,
  ): Promise<BoxBuildProject> => {
    const project = await loadProject(orgId, projectId);
    assertOpen(project);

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

    const updated = await repo.submitRequirements(orgId, projectId, ndaRequired);
    // Lost the race: another request submitted between the check above and the update, and
    // its `phase = 'PROJECT_CREATED'` predicate matched no rows for us.
    if (!updated) {
      throw createError(409, 'Requirements have already been submitted for this project');
    }
    return toBoxBuildProject(updated);
  };

  return {
    createProject,
    getProject,
    listSections,
    getSection,
    saveSection,
    updateBoms,
    listFirmwareBoards,
    replaceFirmwareBoards,
    submitRequirements,
  };
};

export type BoxBuildService = ReturnType<typeof createBoxBuildService>;
