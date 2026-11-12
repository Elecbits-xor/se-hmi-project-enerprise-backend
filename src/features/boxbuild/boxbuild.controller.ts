import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { boxbuildProjectEvents } from '../notifications/emitters/boxbuild.emitter.js';
import { withNotifications } from '../notifications/withNotifications.js';
import { isBoxBuildSection, type BoxBuildSectionKey } from './boxbuild-sections/index.js';
import { createPoPiRepository } from '../po-pi/po-pi.repository.js';
import { createBoxBuildProductionRepository } from './boxbuild.production.repository.js';
import { createBoxBuildPhaseReader } from './boxbuild.production.service.js';
import { createBoxBuildQueriesRepository } from './boxbuild.queries.repository.js';
import { createBoxBuildRepository } from './boxbuild.repository.js';
import type {
  CreateBoxBuildProjectInput,
  FirmwareBoardSelectionInput,
  SubmitRequirementsInput,
  EngagementModeInput,
  AddSourcingSectionInput,
  VendorSpecSaveInput,
} from './boxbuild.schema.js';
import type {
  SectionFileRemoveInput,
  SectionFilesAttachInput,
} from './boxbuild.queries.schema.js';
import { createBoxBuildService } from './boxbuild.service.js';

/** Composition root. Everything a save has to decide beyond the section itself — a vendor's
 *  verdict, an accepted quote, a live PO/PI — is read by the repository inside its own
 *  transaction, so the service needs only the box build repository. `db` is passed as well
 *  because a checklist file edit opens its own transaction and builds its repository on it. */
const service = (req: Request) =>
  withNotifications(
    createBoxBuildService({
      db: req.db,
      repo: createBoxBuildRepository(req.db),
      poPi: createPoPiRepository(req.db),
      phases: createBoxBuildPhaseReader(createBoxBuildProductionRepository(req.db)),
      queries: createBoxBuildQueriesRepository(req.db),
    }),
    boxbuildProjectEvents,
  );

/** The org every handler here works in. Resolved from the membership, never the body. */
const orgIdOf = (req: Request): string => {
  if (!req.membership) throw createError(403, 'No organization membership');
  return req.membership.orgId;
};

const projectIdOf = (req: Request): string => {
  const { projectId } = req.params;
  if (!isUuid(projectId)) throw createError(400, 'Invalid project id');
  return projectId;
};

/**
 * Resolve `:section`. An unknown key is a 404 — the same answer `upload.controller.ts`
 * gives an unknown `:fileType`, and for the same reason: the path names a resource that
 * does not exist, rather than a request that is malformed.
 */
const sectionOf = (req: Request): BoxBuildSectionKey => {
  const { section } = req.params;
  if (!isBoxBuildSection(section)) {
    throw createError(404, `Unknown section: ${section}`);
  }
  return section;
};

/**
 * The board named in the path, as a number.
 *
 * Left unvalidated here on purpose: the only useful message names the project's own
 * `boardsCount`, which the service holds and the controller does not. A non-numeric
 * segment becomes NaN and fails the service's integer check with that message, rather
 * than a vaguer one from here.
 */
const boardIndexOf = (req: Request): number => Number(req.params.boardIndex);

export const boxbuildController = {
  createProject: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const data: CreateBoxBuildProjectInput = req.body;
    const project = await service(req).createProject(data, {
      orgId: req.membership.orgId,
      membershipId: req.membership.membershipId,
    });

    req.log.info(
      {
        orgId: req.membership.orgId,
        projectId: project.id,
        projectName: project.projectName,
        boardsCount: project.boardsCount,
        totalUnits: project.totalUnits,
      },
      'boxbuild project created',
    );

    res.status(201).json(project);
  },

  getProject: async (req: Request, res: Response): Promise<void> => {
    const orgId = orgIdOf(req);

    const { id } = req.params;
    if (!isUuid(id)) throw createError(400, 'Invalid project id');

    res.json(await service(req).getOwnProject(orgId, id));
  },

  listSections: async (req: Request, res: Response): Promise<void> => {
    const orgId = orgIdOf(req);
    res.json(await service(req).listSections(orgId, projectIdOf(req)));
  },

  getSection: async (req: Request, res: Response): Promise<void> => {
    const orgId = orgIdOf(req);
    res.json(
      await service(req).getSection(orgId, projectIdOf(req), sectionOf(req), null),
    );
  },

  getBoardSection: async (req: Request, res: Response): Promise<void> => {
    const orgId = orgIdOf(req);
    res.json(
      await service(req).getSection(
        orgId,
        projectIdOf(req),
        sectionOf(req),
        boardIndexOf(req),
      ),
    );
  },

  saveSection: async (req: Request, res: Response): Promise<void> => {
    await saveSectionRequest(req, res, null);
  },

  saveBoardSection: async (req: Request, res: Response): Promise<void> => {
    await saveSectionRequest(req, res, boardIndexOf(req));
  },

  attachSectionFiles: async (req: Request, res: Response): Promise<void> => {
    await attachFilesRequest(req, res, null);
  },

  attachBoardSectionFiles: async (req: Request, res: Response): Promise<void> => {
    await attachFilesRequest(req, res, boardIndexOf(req));
  },

  removeSectionFile: async (req: Request, res: Response): Promise<void> => {
    await removeFileRequest(req, res, null);
  },

  removeBoardSectionFile: async (req: Request, res: Response): Promise<void> => {
    await removeFileRequest(req, res, boardIndexOf(req));
  },

  saveVendorSpec: async (req: Request, res: Response): Promise<void> => {
    await saveVendorSpecRequest(req, res, null);
  },

  saveBoardVendorSpec: async (req: Request, res: Response): Promise<void> => {
    await saveVendorSpecRequest(req, res, boardIndexOf(req));
  },

  listFirmwareBoards: async (req: Request, res: Response): Promise<void> => {
    const orgId = orgIdOf(req);
    res.json(await service(req).listFirmwareBoards(orgId, projectIdOf(req)));
  },

  replaceFirmwareBoards: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { boardIndexes }: FirmwareBoardSelectionInput = req.body;
    const result = await service(req).replaceFirmwareBoards(
      req.membership.orgId,
      projectIdOf(req),
      boardIndexes,
    );

    // Worth a line of its own: this is the one write that DELETES a customer's saved work,
    // so an operator asking "where did board 3's firmware go?" has an answer.
    req.log.info(
      {
        orgId: req.membership.orgId,
        projectId: result.projectId,
        firmwareBoardIndexes: result.firmwareBoardIndexes,
        deletedBoardIndexes: result.deletedBoardIndexes,
      },
      'boxbuild firmware board selection replaced',
    );

    res.json(result);
  },

  submitRequirements: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { ndaRequired }: SubmitRequirementsInput = req.body;
    const project = await service(req).submitRequirements(
      req.membership.orgId,
      projectIdOf(req),
      ndaRequired,
      req.membership.membershipId,
    );

    // Worth saying out loud that this also opened the RFQ: an operator asking why elecbits has
    // a project in its inbox that nobody shared with it has the answer on this line.
    req.log.info(
      {
        orgId: req.membership.orgId,
        projectId: project.id,
        boardsCount: project.boardsCount,
        firmwareBoardIndexes: project.firmwareBoardIndexes,
        ndaRequired: project.ndaRequired,
      },
      'boxbuild requirements submitted, rfq opened to elecbits',
    );

    res.json(project);
  },

  setEngagementMode: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { engagementMode }: EngagementModeInput = req.body;
    const project = await service(req).setEngagementMode(
      req.membership.orgId,
      projectIdOf(req),
      engagementMode,
    );

    req.log.info(
      { orgId: req.membership.orgId, projectId: project.id, engagementMode },
      'boxbuild engagement mode set',
    );

    res.json(project);
  },

  addSourcingSection: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { section }: AddSourcingSectionInput = req.body;
    const project = await service(req).addSourcingSection(
      req.membership.orgId,
      projectIdOf(req),
      section,
    );

    req.log.info(
      {
        orgId: req.membership.orgId,
        projectId: project.id,
        section,
        sourcingSections: project.sourcingSections,
      },
      'boxbuild sourcing stage added',
    );

    res.json(project);
  },
};

/**
 * Shared body for the two save handlers. They differ only in where the board comes from —
 * the path, or nowhere at all — so the scope decision itself stays in the service, which
 * takes it from the section key rather than from whichever route was matched.
 */
const saveSectionRequest = async (
  req: Request,
  res: Response,
  boardIndex: number | null,
): Promise<void> => {
  if (!req.membership) throw createError(403, 'No organization membership');

  const section = await service(req).saveSection({
    orgId: req.membership.orgId,
    projectId: projectIdOf(req),
    section: sectionOf(req),
    boardIndex,
    body: req.body,
    membershipId: req.membership.membershipId,
  });

  req.log.info(
    {
      orgId: req.membership.orgId,
      projectId: section.projectId,
      section: section.section,
      boardIndex: section.boardIndex,
      version: section.version,
    },
    'boxbuild section saved',
  );

  res.json(section);
};

/**
 * Shared bodies for the checklist's file attach and remove, split by board scope exactly as the
 * plain saves are. The body names a slot and the files, never a payload: the service merges
 * them into the stored section and saves it through the form's own path.
 */
const attachFilesRequest = async (
  req: Request,
  res: Response,
  boardIndex: number | null,
): Promise<void> => {
  if (!req.membership) throw createError(403, 'No organization membership');

  const { path, files }: SectionFilesAttachInput = req.body;
  const section = await service(req).attachSectionFiles({
    orgId: req.membership.orgId,
    projectId: projectIdOf(req),
    section: sectionOf(req),
    boardIndex,
    membershipId: req.membership.membershipId,
    path,
    files,
  });

  req.log.info(
    {
      orgId: req.membership.orgId,
      projectId: section.projectId,
      section: section.section,
      boardIndex: section.boardIndex,
      path,
      documentIds: files.map((file) => file.documentId),
      version: section.version,
    },
    'boxbuild section files attached',
  );

  res.json(section);
};

const removeFileRequest = async (
  req: Request,
  res: Response,
  boardIndex: number | null,
): Promise<void> => {
  if (!req.membership) throw createError(403, 'No organization membership');

  const { path, documentId }: SectionFileRemoveInput = req.body;
  const section = await service(req).removeSectionFile({
    orgId: req.membership.orgId,
    projectId: projectIdOf(req),
    section: sectionOf(req),
    boardIndex,
    membershipId: req.membership.membershipId,
    path,
    documentId,
  });

  req.log.info(
    {
      orgId: req.membership.orgId,
      projectId: section.projectId,
      section: section.section,
      boardIndex: section.boardIndex,
      path,
      documentId,
      version: section.version,
    },
    'boxbuild section file removed',
  );

  res.json(section);
};

/**
 * Shared body for the two vendor-copy handlers, split by board scope exactly as the plain save
 * handlers are. `role` decides only whether the caller may pull back a forwarded quote, which is
 * an owner's call; the service applies it under the lock.
 */
const saveVendorSpecRequest = async (
  req: Request,
  res: Response,
  boardIndex: number | null,
): Promise<void> => {
  if (!req.membership) throw createError(403, 'No organization membership');

  const { vendorOrgId, data }: VendorSpecSaveInput = req.body;
  const result = await service(req).saveVendorSpec({
    orgId: req.membership.orgId,
    projectId: projectIdOf(req),
    section: sectionOf(req),
    boardIndex,
    vendorOrgId,
    body: data,
    membershipId: req.membership.membershipId,
    callerIsOwner: req.membership.role === 'owner',
  });

  req.log.info(
    {
      orgId: req.membership.orgId,
      projectId: result.projectId,
      section: result.section,
      boardIndex: result.boardIndex,
      vendorOrgId: result.vendorOrgId,
      version: result.version,
      forwardWithdrawn: result.forwardWithdrawn,
    },
    'boxbuild vendor spec saved',
  );

  res.json(result);
};
