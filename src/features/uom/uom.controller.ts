import type { Request, Response } from 'express';
import createError from 'http-errors';
import { createUomRepository } from './uom.repository.js';
import { createUomRequestRepository } from './uom.request.repository.js';
import { createUomRequestService } from './uom.request.service.js';
import type {
  ApproveUomRequestInput,
  CreateUomInput,
  CreateUomRequestInput,
  ListActiveUomsQuery,
  ListUomRequestsQuery,
  ListUomsQuery,
  RejectUomRequestInput,
  UpdateUomInput,
} from './uom.schema.js';
import { createUomService } from './uom.service.js';

/** Composition roots: build the services with request-scoped repositories. */
const uomService = (req: Request) =>
  createUomService({ repo: createUomRepository(req.db) });
const requestService = (req: Request) =>
  createUomRequestService({
    repo: createUomRequestRepository(req.db),
    uomRepo: createUomRepository(req.db),
  });

/**
 * The caller's resolved membership, or a 403. On the neutral request routes it is their membership
 * in the org (loadOrgMembership); on the platform routes it is their platform membership
 * (loadPlatformMembership) — either way, the id recorded against what they did.
 */
const membershipOf = (req: Request): { orgId: string; membershipId: string } => {
  if (!req.membership) throw createError(403, 'No organization membership');
  return { orgId: req.membership.orgId, membershipId: req.membership.membershipId };
};

/**
 * A path parameter. Not shape-checked here: an unrecognised code or id is a 404 (no such unit or
 * request), which is the answer a well-formed unknown one gets too.
 */
const param = (req: Request, name: 'code' | 'id'): string => {
  const value = req.params[name];
  if (!value) throw createError(400, `Invalid ${name}`);
  return value;
};

/**
 * HTTP layer for the UOM list and requests. The route chain has already authenticated the caller,
 * resolved their membership and validated the body/query — so here we read the resolved context
 * and delegate.
 */
export const uomController = {
  // --- Neutral: any authenticated user / any member of the org -------------

  listActive: async (req: Request, res: Response): Promise<void> => {
    // Parsed + defaulted by validateQuery (see the route).
    const query: ListActiveUomsQuery = res.locals.query;
    res.json(await uomService(req).listActive(query));
  },

  createRequest: async (req: Request, res: Response): Promise<void> => {
    const ctx = membershipOf(req);
    const data: CreateUomRequestInput = req.body;

    const request = await requestService(req).create(data, ctx);

    req.log.info(
      { orgId: ctx.orgId, uomRequestId: request.id, name: request.name },
      'unit of measure requested',
    );
    res.status(201).json(request);
  },

  listOrgRequests: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = membershipOf(req);
    const query: ListUomRequestsQuery = res.locals.query;
    res.json(await requestService(req).listForOrg(orgId, query));
  },

  // --- Platform ---------------------------------------------------------------

  list: async (req: Request, res: Response): Promise<void> => {
    const query: ListUomsQuery = res.locals.query;
    res.json(await uomService(req).list(query));
  },

  create: async (req: Request, res: Response): Promise<void> => {
    const { membershipId } = membershipOf(req);
    const data: CreateUomInput = req.body;

    const uom = await uomService(req).create(data, membershipId);

    // The code is derived rather than chosen, so this line is also the record of what the name
    // became — the first thing to look at when someone insists they asked for something else.
    req.log.info(
      { uomCode: uom.code, name: uom.name, category: uom.category },
      'unit of measure created',
    );
    res.status(201).json(uom);
  },

  update: async (req: Request, res: Response): Promise<void> => {
    const data: UpdateUomInput = req.body;

    const uom = await uomService(req).update(param(req, 'code'), data);

    req.log.info(
      // The status is logged on every edit, not only when it changed: retirement is the change here
      // with consequences for every line written afterwards, and this is where it is traced from.
      { uomCode: uom.code, status: uom.status, fields: Object.keys(data) },
      'unit of measure updated',
    );
    res.json(uom);
  },

  listRequests: async (req: Request, res: Response): Promise<void> => {
    const query: ListUomRequestsQuery = res.locals.query;
    res.json(await requestService(req).list(query));
  },

  approveRequest: async (req: Request, res: Response): Promise<void> => {
    const { membershipId } = membershipOf(req);
    const data: ApproveUomRequestInput = req.body;

    const result = await requestService(req).approve(
      param(req, 'id'),
      data,
      membershipId,
    );

    req.log.info(
      { uomRequestId: result.request.id, uomCode: result.uom.code },
      'unit of measure request approved',
    );
    res.json(result);
  },

  rejectRequest: async (req: Request, res: Response): Promise<void> => {
    const { membershipId } = membershipOf(req);
    const data: RejectUomRequestInput = req.body;

    const request = await requestService(req).reject(
      param(req, 'id'),
      data.reason,
      membershipId,
    );

    req.log.info({ uomRequestId: request.id }, 'unit of measure request rejected');
    res.json(request);
  },
};
