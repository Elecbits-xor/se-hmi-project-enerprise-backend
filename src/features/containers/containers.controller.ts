import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createContainerRepository } from './containers.repository.js';
import type {
  CreateContainerInput,
  ListContainersQuery,
  UpdateContainerInput,
} from './containers.schema.js';
import { createContainerService } from './containers.service.js';

/** Composition root: build the container service with a request-scoped repository. */
const service = (req: Request) =>
  createContainerService({ repo: createContainerRepository(req.db) });

/** The caller's resolved org + membership, or a 403. Every handler needs both. */
const context = (req: Request): { orgId: string; membershipId: string } => {
  if (!req.membership) throw createError(403, 'No organization membership');
  return {
    orgId: req.membership.orgId,
    membershipId: req.membership.membershipId,
  };
};

/** A validated uuid path param, or a 400 naming which one was wrong. */
const uuidParam = (req: Request, name: string): string => {
  const value = req.params[name];
  if (!isUuid(value)) throw createError(400, `Invalid ${name}`);
  return value;
};

/**
 * HTTP layer for containers. The route chain has already authenticated the caller, loaded their
 * membership and validated the body/query — so each handler reads the resolved context, delegates,
 * and logs what the write settled on.
 */
export const containersController = {
  createContainer: async (req: Request, res: Response): Promise<void> => {
    const ctx = context(req);
    const data: CreateContainerInput = req.body;

    const container = await service(req).createContainer(data, ctx);

    req.log.info(
      {
        orgId: ctx.orgId,
        containerId: container.id,
        containerCode: container.containerCode,
        containerTypeId: container.containerTypeId,
        // Where it starts. Null is the normal case for a carrier being labelled before it is put
        // anywhere, and knowing which carriers were registered unplaced is how a putaway backlog
        // gets explained.
        currentBinId: container.currentBinId,
      },
      'container created',
    );

    res.status(201).json(container);
  },

  listContainers: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    // Parsed + defaulted by validateQuery (see the route).
    const query: ListContainersQuery = res.locals.query;
    res.json(await service(req).listContainers(orgId, query));
  },

  getContainer: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    res.json(await service(req).getContainer(orgId, uuidParam(req, 'id')));
  },

  updateContainer: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const data: UpdateContainerInput = req.body;
    const id = uuidParam(req, 'id');

    const container = await service(req).updateContainer(orgId, id, data);

    req.log.info(
      {
        orgId,
        containerId: id,
        // Location and status on every edit, not only when they changed: a carrier that moved and a
        // carrier taken out of service are the two things somebody later needs to date, and reading
        // them off `fields` alone would not say what they ended up as.
        currentBinId: container.currentBinId,
        status: container.status,
        fields: Object.keys(data),
      },
      'container updated',
    );

    res.json(container);
  },
};
