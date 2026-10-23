import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { attachmentDisposition, presignGetUrl } from '../../shared/s3.js';
import { createPoPiRepository } from '../po-pi/po-pi.repository.js';
import { createProjectCopyRepository } from '../project-copy/project-copy.repository.js';
import { createRelationshipsRepository } from '../relationships/relationships.repository.js';
import { createBoxBuildIntakeRepository } from './boxbuild.intake.repository.js';
import type { IntakeProjectListQuery } from './boxbuild.intake.schema.js';
import {
  createBoxBuildIntakeService,
  type IntakeProjectCtx,
} from './boxbuild.intake.service.js';
import { createBoxBuildProductionRepository } from './boxbuild.production.repository.js';
import { createBoxBuildPhaseReader } from './boxbuild.production.service.js';
import { queriesServiceFor, queryIdOf } from './boxbuild.queries.controller.js';
import { createBoxBuildQueriesRepository } from './boxbuild.queries.repository.js';
import type {
  CreateRequirementQueriesInput,
  RequirementQueryPatchInput,
} from './boxbuild.queries.schema.js';
import type { OperatorQueryCtx } from './boxbuild.queries.service.js';
import { createBoxBuildRepository } from './boxbuild.repository.js';
import { createBoxBuildService } from './boxbuild.service.js';

/**
 * Composition root: the intake service over request-scoped repositories, with the box build
 * service whose project and section DTOs the detail reuses, the relationships repository whose
 * active link is the project gate, and the project-copy repository's lookup of who Elecbits is.
 */
const intakeServiceFor = (req: Request) => {
  const queries = createBoxBuildQueriesRepository(req.db);
  return createBoxBuildIntakeService({
    repo: createBoxBuildIntakeRepository(req.db),
    boxbuild: createBoxBuildRepository(req.db),
    projects: createBoxBuildService({
      db: req.db,
      repo: createBoxBuildRepository(req.db),
      poPi: createPoPiRepository(req.db),
      phases: createBoxBuildPhaseReader(createBoxBuildProductionRepository(req.db)),
      queries,
    }),
    queries,
    queriesService: queriesServiceFor(req),
    relationships: createRelationshipsRepository(req.db),
    elecbits: createProjectCopyRepository(req.db),
    // An attachment disposition, so the operator's "download" saves the file under its own
    // name instead of navigating the tab to a PDF.
    presign: (key, filename) =>
      presignGetUrl(key, undefined, attachmentDisposition(filename)),
    log: req.log,
  });
};

/** The caller's own org, from the membership — Elecbits, if the service agrees. */
const callerOrgIdOf = (req: Request): string => {
  if (!req.membership) throw createError(403, 'No vendor membership');
  return req.membership.orgId;
};

const projectCtx = (req: Request): IntakeProjectCtx => {
  const { projectId } = req.params;
  if (!isUuid(projectId)) throw createError(400, 'Invalid project id');
  return { callerOrgId: callerOrgIdOf(req), projectId };
};

/** The gated project and the operator, for the query writes the queries service applies. */
const operatorCtx = async (req: Request): Promise<OperatorQueryCtx> => {
  if (!req.membership) throw createError(403, 'No vendor membership');
  const { orgId, membershipId } = req.membership;
  const project = await intakeServiceFor(req).resolveProject(projectCtx(req));
  return { project, actor: { orgId, membershipId } };
};

/**
 * HTTP layer for Elecbits' requirement intake — mounted at
 * /vendor/orgs/:orgId/boxbuild/intake. `:orgId` is the caller's own vendor org; the customer is
 * read off the project by the service, never taken from the request.
 */
export const boxbuildIntakeController = {
  listProjects: async (req: Request, res: Response): Promise<void> => {
    const query: IntakeProjectListQuery = res.locals.query;
    res.json(
      await intakeServiceFor(req).listProjects(
        { callerOrgId: callerOrgIdOf(req) },
        query,
      ),
    );
  },

  getProject: async (req: Request, res: Response): Promise<void> => {
    res.json(await intakeServiceFor(req).getProjectDetail(projectCtx(req)));
  },

  getProjectFile: async (req: Request, res: Response): Promise<void> => {
    const { documentId } = req.params;
    if (!isUuid(documentId)) throw createError(400, 'Invalid document id');
    res.json(await intakeServiceFor(req).getProjectFile(projectCtx(req), documentId));
  },

  createQueries: async (req: Request, res: Response): Promise<void> => {
    const { queries }: CreateRequirementQueriesInput = req.body;
    const ctx = await operatorCtx(req);
    res
      .status(201)
      .json({ queries: await queriesServiceFor(req).createQueries(ctx, queries) });
  },

  patchQuery: async (req: Request, res: Response): Promise<void> => {
    const patch: RequirementQueryPatchInput = req.body;
    const queryId = queryIdOf(req);
    const ctx = await operatorCtx(req);
    res.json(await queriesServiceFor(req).patchQuery(ctx, queryId, patch));
  },

  deleteQuery: async (req: Request, res: Response): Promise<void> => {
    const queryId = queryIdOf(req);
    const ctx = await operatorCtx(req);
    await queriesServiceFor(req).deleteQuery(ctx, queryId);
    res.status(204).end();
  },
};
