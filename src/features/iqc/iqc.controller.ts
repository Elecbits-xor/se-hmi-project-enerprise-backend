import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createIqcRepository } from './iqc.repository.js';
import { createIqcService } from './iqc.service.js';

const service = (req: Request) => createIqcService({ repo: createIqcRepository(req.db) });

const context = (req: Request): { orgId: string; membershipId: string } => {
  if (!req.membership) throw createError(403, 'No organization membership');
  return { orgId: req.membership.orgId, membershipId: req.membership.membershipId };
};

const uuidParam = (req: Request, name: string): string => {
  const value = req.params[name];
  if (!isUuid(value)) throw createError(400, `Invalid ${name}`);
  return value;
};

export const iqcController = {
  // Settings
  getSettings: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const result = await service(req).getSettings(orgId, membershipId);
    res.json(result);
  },

  updateSettings: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const result = await service(req).updateSettings(orgId, req.body, membershipId);
    res.json(result);
  },

  // AQL Plans
  listAqlPlans: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const result = await service(req).listAqlPlans(orgId, membershipId);
    res.json(result);
  },

  getAqlPlan: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const result = await service(req).getAqlPlan(
      orgId,
      uuidParam(req, 'id'),
      membershipId,
    );
    res.json(result);
  },

  createAqlPlan: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const result = await service(req).createAqlPlan(orgId, req.body, membershipId);
    res.status(201).json(result);
  },

  updateAqlPlan: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const result = await service(req).updateAqlPlan(
      orgId,
      uuidParam(req, 'id'),
      req.body,
      membershipId,
    );
    res.json(result);
  },

  deleteAqlPlan: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    await service(req).deleteAqlPlan(orgId, uuidParam(req, 'id'), membershipId);
    res.status(204).end();
  },

  resolveSampling: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const query = res.locals.query as { lotSize: number };
    const result = await service(req).resolveSampling(
      orgId,
      uuidParam(req, 'id'),
      query.lotSize,
    );
    res.json(result);
  },

  // Checklists
  listChecklists: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const result = await service(req).listChecklists(
      orgId,
      res.locals.query,
      membershipId,
    );
    res.json(result);
  },

  getChecklist: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const result = await service(req).getChecklist(
      orgId,
      uuidParam(req, 'id'),
      membershipId,
    );
    res.json(result);
  },

  createChecklist: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const result = await service(req).createChecklist(orgId, req.body, membershipId);
    res.status(201).json(result);
  },

  updateChecklist: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const result = await service(req).updateChecklist(
      orgId,
      uuidParam(req, 'id'),
      req.body,
      membershipId,
    );
    res.json(result);
  },

  publishChecklist: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const result = await service(req).publishChecklist(
      orgId,
      uuidParam(req, 'id'),
      membershipId,
    );
    res.json(result);
  },

  deleteChecklist: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    await service(req).deleteChecklist(orgId, uuidParam(req, 'id'), membershipId);
    res.status(204).end();
  },

  // Failure Reasons
  listFailureReasons: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const result = await service(req).listFailureReasons(
      orgId,
      res.locals.query,
      membershipId,
    );
    res.json(result);
  },

  createFailureReason: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const result = await service(req).createFailureReason(orgId, req.body, membershipId);
    res.status(201).json(result);
  },

  updateFailureReason: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const result = await service(req).updateFailureReason(
      orgId,
      uuidParam(req, 'id'),
      req.body,
      membershipId,
    );
    res.json(result);
  },

  toggleFailureReasonActive: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const result = await service(req).toggleFailureReasonActive(
      orgId,
      uuidParam(req, 'id'),
      membershipId,
    );
    res.json(result);
  },

  deleteFailureReason: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    await service(req).deleteFailureReason(orgId, uuidParam(req, 'id'), membershipId);
    res.status(204).end();
  },

  // Audit Logs
  listAuditLogs: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const result = await service(req).listAuditLogs(orgId, res.locals.query);
    res.json(result);
  },

  // --- IQC Tasks (Phase 2 Execution) ----------------------------------------
  listTasks: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const result = await service(req).listTasks(orgId, res.locals.query);
    res.json(result);
  },

  getTasksSummary: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const result = await service(req).getTasksSummary(orgId);
    res.json(result);
  },

  getTask: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const result = await service(req).getTask(orgId, uuidParam(req, 'id'));
    res.json(result);
  },

  getTaskTimeline: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const result = await service(req).getTaskTimeline(orgId, uuidParam(req, 'id'));
    res.json(result);
  },

  assignTask: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const result = await service(req).assignTask(
      orgId,
      uuidParam(req, 'id'),
      req.body,
      membershipId,
    );
    res.json(result);
  },

  updateTaskSample: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const result = await service(req).updateTaskSample(
      orgId,
      uuidParam(req, 'id'),
      req.body,
      membershipId,
    );
    res.json(result);
  },

  startTask: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const result = await service(req).startTask(
      orgId,
      uuidParam(req, 'id'),
      membershipId,
    );
    res.json(result);
  },

  submitInspection: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const result = await service(req).submitInspection(
      orgId,
      uuidParam(req, 'id'),
      req.body,
      membershipId,
    );
    res.json(result);
  },

  approveTask: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const result = await service(req).approveTask(
      orgId,
      uuidParam(req, 'id'),
      req.body,
      membershipId,
    );
    res.json(result);
  },

  rejectTask: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const result = await service(req).rejectTask(
      orgId,
      uuidParam(req, 'id'),
      req.body,
      membershipId,
    );
    res.json(result);
  },

  requestReinspection: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const result = await service(req).requestReinspection(
      orgId,
      uuidParam(req, 'id'),
      req.body,
      membershipId,
    );
    res.json(result);
  },

  generateTasksFromGrn: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const result = await service(req).generateTasksFromGrn(
      orgId,
      req.body.grnId,
      membershipId,
    );
    res.status(201).json(result);
  },
};
