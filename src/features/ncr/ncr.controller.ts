import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createDocumentKindRepository } from '../document-kind/document-kind.repository.js';
import { ncrEvents } from '../notifications/emitters/quality.emitter.js';
import { withNotifications } from '../notifications/withNotifications.js';
import { createNcrRepository } from './ncr.repository.js';
import { createNcrService } from './ncr.service.js';
import type {
  CloseNcrInput,
  ListEligibleIqcTasksQuery,
  ListNcrsQuery,
} from './ncr.schema.js';

/**
 * Composition root: instantiates request-scoped NCR service with injected repository.
 */
const service = (req: Request) =>
  withNotifications(
    createNcrService({
      repo: createNcrRepository(req.db),
      db: req.db,
      documentKinds: createDocumentKindRepository(req.db),
      log: req.log,
    }),
    ncrEvents,
  );

const context = (
  req: Request,
): { orgId: string; userName: string; membershipId: string } => {
  if (!req.membership) throw createError(403, 'No organization membership');
  /*
   * The person's own name, as the report will print it forever.
   *
   * The email's local part is the LAST resort, for a user who has never set a name: deriving a
   * label from an address puts a mail handle on a quality document instead of a person. A role
   * is not a name at all, so it is not a fallback here.
   */
  const userName =
    req.membership.userName?.trim() || req.auth?.email?.split('@')[0] || 'Unknown user';
  return {
    orgId: req.membership.orgId,
    userName,
    // Stock postings are attributed to the membership, not to a display name.
    membershipId: req.membership.membershipId,
  };
};

const uuidParam = (req: Request, name: string): string => {
  const value = req.params[name];
  if (!isUuid(value)) throw createError(400, `Invalid ${name}`);
  return value;
};

/**
 * HTTP controller for Non-Conformance Reports (NCR).
 *
 * Thin HTTP layer: extracts authenticated context, validated parameters and inputs,
 * calls service, logs significant domain mutations, and returns JSON.
 */
export const ncrController = {
  listNcrs: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    // validateQuery stashes the coerced, defaulted value here; `req.query` is the raw strings.
    const query: ListNcrsQuery = res.locals.query;
    const result = await service(req).listNcrs(orgId, query);
    res.json(result);
  },

  getNcrSummary: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const result = await service(req).getNcrSummary(orgId);
    res.json(result);
  },

  listEligibleIqcTasks: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const query: ListEligibleIqcTasksQuery = res.locals.query;
    const result = await service(req).listEligibleIqcTasks(orgId, query);
    res.json(result);
  },

  createNcr: async (req: Request, res: Response): Promise<void> => {
    const { orgId, userName, membershipId } = context(req);
    const result = await service(req).createNcr(orgId, req.body, userName, membershipId);
    req.log.info({ orgId, ncrId: result.id, ncrNumber: result.ncrNumber }, 'ncr created');
    res.status(201).json(result);
  },

  createNcrFromIqc: async (req: Request, res: Response): Promise<void> => {
    const { orgId, userName, membershipId } = context(req);
    const iqcTaskId = uuidParam(req, 'iqcTaskId');
    const result = await service(req).createNcrFromIqc(
      orgId,
      iqcTaskId,
      userName,
      membershipId,
    );
    req.log.info(
      { orgId, ncrId: result.id, ncrNumber: result.ncrNumber, iqcTaskId },
      'ncr prefilled from iqc task',
    );
    res.status(201).json(result);
  },

  getNcr: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const result = await service(req).getNcr(orgId, uuidParam(req, 'id'));
    res.json(result);
  },

  getNcrReport: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const id = uuidParam(req, 'id');
    const result = await service(req).getNcrReport(orgId, id, membershipId);
    req.log.info(
      { orgId, ncrId: id, regenerated: result.regenerated },
      'ncr report served',
    );
    res.json(result);
  },

  updateNcr: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const id = uuidParam(req, 'id');
    const result = await service(req).updateNcr(orgId, id, req.body);
    req.log.info({ orgId, ncrId: id }, 'ncr updated');
    res.json(result);
  },

  approveDisposition: async (req: Request, res: Response): Promise<void> => {
    const { orgId, userName, membershipId } = context(req);
    const id = uuidParam(req, 'id');
    const result = await service(req).approveDisposition(
      orgId,
      id,
      req.body,
      userName,
      membershipId,
    );
    req.log.info(
      { orgId, ncrId: id, disposition: result.disposition },
      'ncr disposition approved',
    );
    res.json(result);
  },

  closeNcr: async (req: Request, res: Response): Promise<void> => {
    const { orgId, userName, membershipId } = context(req);
    const id = uuidParam(req, 'id');
    const data: CloseNcrInput = req.body;
    const result = await service(req).closeNcr(
      orgId,
      id,
      userName,
      membershipId,
      data.sortedGoodQty,
      data.scrapBinId,
      data.warehouseId,
    );
    req.log.info(
      { orgId, ncrId: id, disposition: result.disposition },
      'ncr closed and its disposition posted to stock',
    );
    res.json(result);
  },
};
