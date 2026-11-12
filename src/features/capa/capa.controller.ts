import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createDocumentKindRepository } from '../document-kind/document-kind.repository.js';
import { createNcrRepository } from '../ncr/ncr.repository.js';
import { capaEvents } from '../notifications/emitters/quality.emitter.js';
import { withNotifications } from '../notifications/withNotifications.js';
import { createCapaRepository } from './capa.repository.js';
import { createCapaService } from './capa.service.js';
import type { ListCapasQuery, ListEligibleNcrsQuery } from './capa.schema.js';

/**
 * Composition root: instantiates request-scoped CAPA service with injected repositories.
 */
const service = (req: Request) =>
  withNotifications(
    createCapaService({
      repo: createCapaRepository(req.db),
      ncrRepo: createNcrRepository(req.db),
      db: req.db,
      documentKinds: createDocumentKindRepository(req.db),
      log: req.log,
    }),
    capaEvents,
  );

const context = (
  req: Request,
): { orgId: string; userName: string; membershipId: string } => {
  if (!req.membership) throw createError(403, 'No organization membership');
  // The person's own name — see the note in `ncr.controller.ts`. The email's local part is the
  // last resort, for a user who has never set one.
  const userName =
    req.membership.userName?.trim() || req.auth?.email?.split('@')[0] || 'Unknown user';
  return {
    orgId: req.membership.orgId,
    userName,
    // A generated report is filed as uploaded by the member who asked for it.
    membershipId: req.membership.membershipId,
  };
};

const uuidParam = (req: Request, name: string): string => {
  const value = req.params[name];
  if (!isUuid(value)) throw createError(400, `Invalid ${name}`);
  return value;
};

/**
 * HTTP controller for Corrective & Preventive Actions (CAPA).
 *
 * Thin HTTP layer: extracts authenticated context, validated parameters and inputs,
 * calls service, logs significant domain mutations, and returns JSON.
 */
export const capaController = {
  listCapas: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    // validateQuery stashes the coerced, defaulted value here; `req.query` is the raw strings.
    const query: ListCapasQuery = res.locals.query;
    const result = await service(req).listCapas(orgId, query);
    res.json(result);
  },

  listEligibleNcrs: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const query: ListEligibleNcrsQuery = res.locals.query;
    const result = await service(req).listEligibleNcrs(orgId, query);
    res.json(result);
  },

  createCapa: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const result = await service(req).createCapa(orgId, req.body, membershipId);
    req.log.info(
      { orgId, capaId: result.id, capaNumber: result.capaNumber, ncrId: result.ncrId },
      'capa created',
    );
    res.status(201).json(result);
  },

  getCapa: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const result = await service(req).getCapa(orgId, uuidParam(req, 'id'));
    res.json(result);
  },

  getCapaReport: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const id = uuidParam(req, 'id');
    const result = await service(req).getCapaReport(orgId, id, membershipId);
    req.log.info(
      { orgId, capaId: id, regenerated: result.regenerated },
      'capa report served',
    );
    res.json(result);
  },

  updateCapa: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const id = uuidParam(req, 'id');
    const result = await service(req).updateCapa(orgId, id, req.body);
    req.log.info({ orgId, capaId: id, status: result.status }, 'capa updated');
    res.json(result);
  },

  closeCapa: async (req: Request, res: Response): Promise<void> => {
    const { orgId, userName, membershipId } = context(req);
    const id = uuidParam(req, 'id');
    const result = await service(req).closeCapa(orgId, id, userName, membershipId);
    req.log.info({ orgId, capaId: id }, 'capa closed');
    res.json(result);
  },
};
