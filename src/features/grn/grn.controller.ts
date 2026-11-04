import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createDocumentKindRepository } from '../document-kind/document-kind.repository.js';
import { grnEvents } from '../notifications/emitters/receiving.emitter.js';
import { withNotifications } from '../notifications/withNotifications.js';
import { createGrnRepository } from './grn.repository.js';
import type {
  AddGrnLineInput,
  CancelGrnInput,
  CreateGrnInput,
  GrnLabelsQuery,
  ListGrnsQuery,
  UpdateGrnLineInput,
} from './grn.schema.js';
import { createGrnService } from './grn.service.js';
import { createInwardRepository } from '../inward/inward.repository.js';
import { createIqcRepository } from '../iqc/iqc.repository.js';
import { createIqcService } from '../iqc/iqc.service.js';
import { createInwardLineCategoriesService } from '../inward/inward.line-categories.service.js';
import {
  createDistributorCategoriesRepository,
  createDistributorCategoriesService,
} from '../distributor-categories/index.js';

/**
 * Composition root: the GRN service needs both repositories and IQC service for quality hold
 * tasks. Exported for the inward controller, whose note resolution can release a held GRN.
 */
export const grnServiceFor = (req: Request) =>
  createGrnService({
    repo: createGrnRepository(req.db),
    inwardRepo: createInwardRepository(req.db),
    db: req.db,
    iqcService: createIqcService({
      repo: createIqcRepository(req.db),
      db: req.db,
      log: req.log,
    }),
    log: req.log,
    documentKinds: createDocumentKindRepository(req.db),
    lineCategories: createInwardLineCategoriesService({
      inwardRepo: createInwardRepository(req.db),
      distributorCategories: createDistributorCategoriesService({
        repo: createDistributorCategoriesRepository(req.db),
        log: req.log,
      }),
    }),
  });

/** The GRN service as this controller's own create, issue and cancel use it: those announce
 *  themselves. `grnServiceFor` stays raw for the inward flow, which must not. */
const announcingGrnService = (req: Request) =>
  withNotifications(grnServiceFor(req), grnEvents);

const uuidParam = (req: Request, name: string): string => {
  const value = req.params[name];
  if (!isUuid(value)) throw createError(400, `Invalid ${name}`);
  return value;
};

const context = (req: Request): { orgId: string; membershipId: string } => {
  if (!req.membership) throw createError(403, 'No organization membership');
  return { orgId: req.membership.orgId, membershipId: req.membership.membershipId };
};

/** HTTP layer for GRNs. Authentication, membership and body validation have already run. */
export const grnController = {
  /** Mounted under the parent resource, so the id comes from the path rather than the body. */
  create: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const data: CreateGrnInput = req.body;
    const inwardId = uuidParam(req, 'id');

    const grn = await announcingGrnService(req).create(
      orgId,
      inwardId,
      data,
      membershipId,
    );

    req.log.info(
      {
        orgId,
        inwardId,
        grnId: grn.id,
        grnNumber: grn.grnNumber,
        lines: grn.lines.length,
      },
      'grn created',
    );

    res.status(201).json(grn);
  },

  list: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const query: ListGrnsQuery = res.locals.query;
    res.json(await grnServiceFor(req).list(orgId, query));
  },

  get: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    res.json(await grnServiceFor(req).get(orgId, uuidParam(req, 'id')));
  },

  labels: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const id = uuidParam(req, 'id');
    // From `res.locals`, where validateQuery leaves the parsed value: `req.query` is read-only.
    const query: GrnLabelsQuery = res.locals.query;
    const result = await grnServiceFor(req).getLabels(orgId, id, query, membershipId);
    req.log.info(
      { orgId, grnId: id, scope: query.scope, regenerated: result.regenerated },
      'grn labels served',
    );
    res.json(result);
  },

  issue: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const id = uuidParam(req, 'id');

    const grn = await announcingGrnService(req).issue(orgId, id, membershipId);

    req.log.info({ orgId, grnId: id, grnNumber: grn.grnNumber }, 'grn issued');
    res.json(grn);
  },

  updateLine: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const data: UpdateGrnLineInput = req.body;
    const id = uuidParam(req, 'id');
    const lineId = uuidParam(req, 'lineId');

    const line = await grnServiceFor(req).updateLine(orgId, id, lineId, data);

    req.log.info(
      // Which fields changed, not their values: a lot number is the supplier's data.
      { orgId, grnId: id, grnLineId: lineId, fields: Object.keys(data) },
      'grn carton updated',
    );

    res.json(line);
  },

  addLine: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const data: AddGrnLineInput = req.body;
    const id = uuidParam(req, 'id');

    const line = await grnServiceFor(req).addLine(orgId, id, data, membershipId);

    req.log.info(
      { orgId, grnId: id, grnLineId: line.id, lineNo: line.lineNo },
      'grn carton added',
    );

    res.status(201).json(line);
  },

  removeLine: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const id = uuidParam(req, 'id');
    const lineId = uuidParam(req, 'lineId');

    await grnServiceFor(req).removeLine(orgId, id, lineId);

    req.log.info({ orgId, grnId: id, grnLineId: lineId }, 'grn carton removed');
    res.status(204).send();
  },

  cancel: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const data: CancelGrnInput = req.body;
    const id = uuidParam(req, 'id');

    const grn = await announcingGrnService(req).cancel(orgId, id, data, membershipId);

    req.log.info(
      { orgId, grnId: id, grnNumber: grn.grnNumber, previousStatus: grn.status },
      'grn cancelled',
    );

    res.json(grn);
  },
};
