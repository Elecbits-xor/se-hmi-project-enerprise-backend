import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createNcrRepository } from './ncr.repository.js';
import { createNcrService } from './ncr.service.js';
import type { ListEligibleIqcTasksQuery, ListNcrsQuery } from './ncr.schema.js';

/**
 * Composition root: instantiates request-scoped NCR service with injected repository.
 */
const service = (req: Request) => createNcrService({ repo: createNcrRepository(req.db) });

const context = (req: Request): { orgId: string; userName: string } => {
  if (!req.membership) throw createError(403, 'No organization membership');
  const userName =
    req.auth?.email?.split('@')[0] || req.membership.role || 'Quality Inspector';
  return { orgId: req.membership.orgId, userName };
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
    const { orgId, userName } = context(req);
    const result = await service(req).createNcr(orgId, req.body, userName);
    req.log.info({ orgId, ncrId: result.id, ncrNumber: result.ncrNumber }, 'ncr created');
    res.status(201).json(result);
  },

  createNcrFromIqc: async (req: Request, res: Response): Promise<void> => {
    const { orgId, userName } = context(req);
    const iqcTaskId = uuidParam(req, 'iqcTaskId');
    const result = await service(req).createNcrFromIqc(orgId, iqcTaskId, userName);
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

  updateNcr: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const id = uuidParam(req, 'id');
    const result = await service(req).updateNcr(orgId, id, req.body);
    req.log.info({ orgId, ncrId: id }, 'ncr updated');
    res.json(result);
  },

  approveDisposition: async (req: Request, res: Response): Promise<void> => {
    const { orgId, userName } = context(req);
    const id = uuidParam(req, 'id');
    const result = await service(req).approveDisposition(orgId, id, req.body, userName);
    req.log.info(
      { orgId, ncrId: id, disposition: result.disposition },
      'ncr disposition approved',
    );
    res.json(result);
  },

  closeNcr: async (req: Request, res: Response): Promise<void> => {
    const { orgId, userName } = context(req);
    const id = uuidParam(req, 'id');
    const result = await service(req).closeNcr(orgId, id, userName);
    req.log.info({ orgId, ncrId: id }, 'ncr closed');
    res.json(result);
  },
};
