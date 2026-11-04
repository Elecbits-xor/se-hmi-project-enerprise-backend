import type { Request, Response } from 'express';
import createError from 'http-errors';
import { createPackagingRepository } from '../packaging/packaging.repository.js';
import { createUomRepository } from '../uom/uom.repository.js';
import { catalogueRequestEvents } from '../notifications/emitters/inventory.emitter.js';
import { withNotifications } from '../notifications/withNotifications.js';
import { createCatalogueRequestRepository } from './catalogue-request.repository.js';
import type {
  ApproveCatalogueRequestInput,
  CreateCatalogueRequestInput,
  ListCatalogueRequestsQuery,
  RejectCatalogueRequestInput,
} from './catalogue-request.schema.js';
import { createCatalogueRequestService } from './catalogue-request.service.js';

/** Composition root: the request service needs both catalogues, since an approval writes to one. */
const baseService = (req: Request) =>
  createCatalogueRequestService({
    repo: createCatalogueRequestRepository(req.db),
    uomRepo: createUomRepository(req.db),
    packagingRepo: createPackagingRepository(req.db),
  });

/** Announcing, from the caller's own face; a request with no membership announces nothing. */
const service = (req: Request) =>
  withNotifications(
    baseService(req),
    req.membership ? catalogueRequestEvents(req.membership.portalType) : {},
  );

/**
 * The caller's resolved membership, or a 403. On the neutral routes it is their membership in the
 * org (loadOrgMembership); on the platform routes it is their platform membership
 * (loadPlatformMembership) — either way, the id recorded against what they did.
 */
const membershipOf = (req: Request): { orgId: string; membershipId: string } => {
  if (!req.membership) throw createError(403, 'No organization membership');
  return { orgId: req.membership.orgId, membershipId: req.membership.membershipId };
};

/** The request id from the path. An unrecognised one is a 404, which the service answers. */
const idParam = (req: Request): string => {
  const value = req.params.id;
  if (!value) throw createError(400, 'Invalid id');
  return value;
};

/**
 * HTTP layer for catalogue requests. The route chain has already authenticated the caller,
 * resolved their membership and validated the body/query — so here we read the resolved context
 * and delegate.
 */
export const catalogueRequestController = {
  // --- Neutral: any member of the org, either face ----------------------------

  create: async (req: Request, res: Response): Promise<void> => {
    const ctx = membershipOf(req);
    const data: CreateCatalogueRequestInput = req.body;

    const request = await service(req).create(data, ctx);

    req.log.info(
      {
        orgId: ctx.orgId,
        catalogueRequestId: request.id,
        kind: request.kind,
        name: request.name,
      },
      'catalogue entry requested',
    );
    res.status(201).json(request);
  },

  listForOrg: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = membershipOf(req);
    // Parsed + defaulted by validateQuery (see the route).
    const query: ListCatalogueRequestsQuery = res.locals.query;
    res.json(await service(req).listForOrg(orgId, query));
  },

  // --- Platform ---------------------------------------------------------------

  list: async (req: Request, res: Response): Promise<void> => {
    const query: ListCatalogueRequestsQuery = res.locals.query;
    res.json(await service(req).list(query));
  },

  approve: async (req: Request, res: Response): Promise<void> => {
    const { membershipId } = membershipOf(req);
    const data: ApproveCatalogueRequestInput = req.body;

    const result = await service(req).approve(idParam(req), data, membershipId);

    req.log.info(
      {
        catalogueRequestId: result.request.id,
        kind: result.request.kind,
        createdCode: result.request.created?.code,
      },
      'catalogue request approved',
    );
    res.json(result);
  },

  reject: async (req: Request, res: Response): Promise<void> => {
    const { membershipId } = membershipOf(req);
    const data: RejectCatalogueRequestInput = req.body;

    const request = await service(req).reject(idParam(req), data.reason, membershipId);

    req.log.info(
      { catalogueRequestId: request.id, kind: request.kind },
      'catalogue request rejected',
    );
    res.json(request);
  },
};
