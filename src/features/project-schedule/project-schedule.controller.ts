import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createRfqRepository } from '../rfq/rfq.repository.js';
import { createRfqService } from '../rfq/rfq.service.js';
import { createProjectScheduleRepository } from './project-schedule.repository.js';
import type {
  CreateScheduleItemInput,
  UpdateScheduleItemInput,
} from './project-schedule.schema.js';
import { createProjectScheduleService } from './project-schedule.service.js';

/**
 * HTTP layer for the project schedule, on both portals. The route chain has authenticated the
 * caller and loaded their membership; here we read the resolved context and delegate. This is the
 * composition root: the service is wired with repos bound to the request's db.
 */
const service = (req: Request) =>
  createProjectScheduleService({
    repo: createProjectScheduleRepository(req.db),
    rfq: createRfqService({ repo: createRfqRepository(req.db) }),
  });

const membershipOf = (req: Request) => {
  if (!req.membership) throw createError(403, 'No organization membership');
  return req.membership;
};

/** `:projectId` is on every route here, so it is validated in one place. */
const projectIdOf = (req: Request): string => {
  const { projectId } = req.params;
  if (!isUuid(projectId)) throw createError(400, 'Invalid project id');
  return projectId;
};

const itemIdOf = (req: Request): string => {
  const { itemId } = req.params;
  if (!isUuid(itemId)) throw createError(400, 'Invalid schedule item id');
  return itemId;
};

const vendorCtx = (req: Request) => {
  const membership = membershipOf(req);
  return { vendorOrgId: membership.orgId, membershipId: membership.membershipId };
};

/** Customer portal (project-schedule.routes.ts). */
export const projectScheduleController = {
  /** Every vendor's schedule on the project. */
  get: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).getAll(membershipOf(req).orgId, projectIdOf(req)));
  },
};

/** Vendor portal (project-schedule.vendor.routes.ts). */
export const vendorProjectScheduleController = {
  /** The vendor's own schedule on the project. */
  get: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).getOwn(membershipOf(req).orgId, projectIdOf(req)));
  },

  addItem: async (req: Request, res: Response): Promise<void> => {
    const data: CreateScheduleItemInput = req.body;
    const result = await service(req).addItem(vendorCtx(req), projectIdOf(req), data);
    req.log.info(
      { projectId: req.params.projectId, itemId: result.id, version: result.version },
      'schedule item added',
    );
    res.status(201).json(result);
  },

  updateItem: async (req: Request, res: Response): Promise<void> => {
    const data: UpdateScheduleItemInput = req.body;
    res.json(
      await service(req).updateItem(
        vendorCtx(req),
        projectIdOf(req),
        itemIdOf(req),
        data,
      ),
    );
  },

  removeItem: async (req: Request, res: Response): Promise<void> => {
    const result = await service(req).removeItem(
      vendorCtx(req),
      projectIdOf(req),
      itemIdOf(req),
    );
    req.log.info(
      {
        projectId: req.params.projectId,
        itemId: req.params.itemId,
        version: result.version,
      },
      'schedule item removed',
    );
    res.json(result);
  },
};
