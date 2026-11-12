import {
  createDistributorCategoriesRepository,
  createDistributorCategoriesService,
} from '../distributor-categories/index.js';
import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { inwardEvents } from '../notifications/emitters/receiving.emitter.js';
import { withNotifications } from '../notifications/withNotifications.js';
import { createInwardRepository } from './inward.repository.js';
import type {
  AddInwardLineInput,
  CreateInwardDiscrepancyInput,
  CreateInwardInput,
  GateEntryInput,
  ListInwardsQuery,
  UpdateInwardDiscrepancyInput,
  UpdateInwardLineInput,
} from './inward.schema.js';
import { createInwardService } from './inward.service.js';
import { grnServiceFor } from '../grn/grn.controller.js';

/** Composition root: build the receiving service with request-scoped repositories. */
const service = (req: Request) =>
  withNotifications(
    createInwardService({
      repo: createInwardRepository(req.db),
      grnService: grnServiceFor(req),
      log: req.log,
      distributorCategories: createDistributorCategoriesService({
        repo: createDistributorCategoriesRepository(req.db),
        log: req.log,
      }),
    }),
    inwardEvents,
  );

/** A validated uuid path param, or a 400 naming which one was wrong. */
const uuidParam = (req: Request, name: string): string => {
  const value = req.params[name];
  if (!isUuid(value)) throw createError(400, `Invalid ${name}`);
  return value;
};

/** The caller's resolved org + membership, or a 403. */
const context = (req: Request): { orgId: string; membershipId: string } => {
  if (!req.membership) throw createError(403, 'No organization membership');
  return {
    orgId: req.membership.orgId,
    membershipId: req.membership.membershipId,
  };
};

/**
 * HTTP layer for receiving. The route chain has already authenticated the caller, loaded
 * their membership and validated the body — so here we read the resolved context and
 * delegate.
 */
export const inwardController = {
  create: async (req: Request, res: Response): Promise<void> => {
    const ctx = context(req);
    const data: CreateInwardInput = req.body;

    const inward = await service(req).create(data, ctx);

    // `source` is not logged: it is 'manual' for every row this handler writes, so it would
    // be a constant. The dispatch path logs its own line, and the column tells the two apart.
    req.log.info(
      {
        orgId: ctx.orgId,
        inwardId: inward.id,
        inwardNumber: inward.inwardNumber,
        vendorName: inward.vendorName,
        lines: inward.lines.length,
      },
      'inward created',
    );

    res.status(201).json(inward);
  },

  createFromOrder: async (req: Request, res: Response): Promise<void> => {
    const ctx = context(req);
    const orderId = uuidParam(req, 'orderId');
    const data = req.body;

    const inward = await service(req).createFromOrder(orderId, data, ctx);

    req.log.info(
      {
        orgId: ctx.orgId,
        orderId,
        inwardId: inward.id,
        inwardNumber: inward.inwardNumber,
        vendorName: inward.vendorName,
        lines: inward.lines.length,
      },
      'inward created from order',
    );

    res.status(201).json(inward);
  },

  list: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    // Parsed, coerced and defaulted by validateQuery, which stashes it here rather than on
    // req.query (a read-only getter in Express). See the route.
    const query: ListInwardsQuery = res.locals.query;

    res.json(await service(req).list(orgId, query));
  },

  get: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    res.json(await service(req).get(orgId, uuidParam(req, 'id')));
  },

  addLine: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const data: AddInwardLineInput = req.body;
    const id = uuidParam(req, 'id');

    const line = await service(req).addLine(orgId, id, data, membershipId);

    req.log.info(
      { orgId, inwardId: id, inwardLineId: line.id, lineNo: line.lineNo },
      'inward line added',
    );

    res.status(201).json(line);
  },

  updateLine: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const data: UpdateInwardLineInput = req.body;
    const id = uuidParam(req, 'id');
    const lineId = uuidParam(req, 'lineId');

    const line = await service(req).updateLine(orgId, id, lineId, data);

    req.log.info(
      // Which fields changed, not their values: a line can carry a supplier's own remarks.
      { orgId, inwardId: id, inwardLineId: lineId, fields: Object.keys(data) },
      'inward line updated',
    );

    res.json(line);
  },

  gateEntry: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const data: GateEntryInput = req.body;
    const id = uuidParam(req, 'id');

    const inward = await service(req).gateEntry(orgId, id, data, membershipId);

    req.log.info(
      {
        orgId,
        inwardId: id,
        inwardNumber: inward.inwardNumber,
        status: inward.status,
      },
      'inward gate entry recorded',
    );

    res.json(inward);
  },

  addDiscrepancy: async (req: Request, res: Response): Promise<void> => {
    const ctx = context(req);
    const data: CreateInwardDiscrepancyInput = req.body;
    const id = uuidParam(req, 'id');

    const discrepancy = await service(req).addDiscrepancy(ctx, id, data);

    req.log.info(
      {
        orgId: ctx.orgId,
        inwardId: id,
        discrepancyId: discrepancy.id,
        discrepancyNumber: discrepancy.discrepancyNumber,
        category: discrepancy.category,
      },
      'inward discrepancy recorded',
    );

    res.status(201).json(discrepancy);
  },

  listDiscrepancies: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const id = uuidParam(req, 'id');

    const discrepancies = await service(req).listDiscrepancies(orgId, id);
    res.json(discrepancies);
  },

  updateDiscrepancy: async (req: Request, res: Response): Promise<void> => {
    const ctx = context(req);
    const id = uuidParam(req, 'id');
    const discrepancyId = uuidParam(req, 'discrepancyId');
    const data: UpdateInwardDiscrepancyInput = req.body;

    const discrepancy = await service(req).updateDiscrepancy(
      ctx,
      id,
      discrepancyId,
      data,
    );

    req.log.info(
      {
        orgId: ctx.orgId,
        inwardId: id,
        discrepancyId,
        status: discrepancy.status,
      },
      'inward discrepancy updated',
    );

    res.json(discrepancy);
  },
};
