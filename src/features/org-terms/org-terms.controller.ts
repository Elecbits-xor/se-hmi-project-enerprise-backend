import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { termsEvents } from '../notifications/emitters/terms.emitter.js';
import { withNotifications } from '../notifications/withNotifications.js';
import { createOrgTermsRepository } from './org-terms.repository.js';
import type {
  CreateOrgTermsInput,
  ListOrgTermsQuery,
  UpdateOrgTermsInput,
} from './org-terms.schema.js';
import { createOrgTermsService, kindFor } from './org-terms.service.js';

/**
 * HTTP layer for an org's terms & conditions.
 *
 * The router has authenticated the caller and loaded their membership; writes additionally passed
 * `requireOwner`. This composition root wires the service with the repo bound to the request db.
 *
 * The KIND is derived per request from the portal the membership was loaded on — customer manages
 * `purchase` terms, vendor `sales` — so one router serves both trees and nothing the client sends,
 * or any mount site, can put a request on the wrong kind.
 */
const service = (req: Request) =>
  withNotifications(
    createOrgTermsService({ repo: createOrgTermsRepository(req.db) }),
    termsEvents,
  );

/**
 * The org and the kind this request is about, from the caller's own membership. One helper so
 * every handler resolves both the same way, and neither can be read from the body.
 */
const scopeOf = (req: Request) => {
  if (!req.membership) throw createError(403, 'No organization membership');
  const { orgId, membershipId, portalType } = req.membership;
  return { orgId, membershipId, kind: kindFor(portalType) };
};

/** The `{id}` path param, validated before it reaches a query. */
const idOf = (req: Request): string => {
  const { id } = req.params;
  if (!id || !isUuid(id)) {
    throw createError(400, 'Invalid terms id', { code: 'ORG_TERMS_INVALID_ID' });
  }
  return id;
};

export const orgTermsController = {
  list: async (req: Request, res: Response): Promise<void> => {
    const { orgId, kind } = scopeOf(req);
    // From `res.locals`, not `req.query`: that is where validateQuery leaves the parsed value,
    // because Express makes `req.query` a read-only getter. Reading the raw query instead would
    // silently drop the schema's `status` default and filter on undefined.
    const query: ListOrgTermsQuery = res.locals.query;
    res.json(await service(req).list(orgId, kind, query));
  },

  get: async (req: Request, res: Response): Promise<void> => {
    const { orgId, kind } = scopeOf(req);
    res.json(await service(req).get(orgId, kind, idOf(req)));
  },

  create: async (req: Request, res: Response): Promise<void> => {
    const { orgId, kind, membershipId } = scopeOf(req);
    const data: CreateOrgTermsInput = req.body;
    res.status(201).json(await service(req).create(orgId, kind, data, membershipId));
  },

  update: async (req: Request, res: Response): Promise<void> => {
    const { orgId, kind } = scopeOf(req);
    const data: UpdateOrgTermsInput = req.body;
    res.json(await service(req).update(orgId, kind, idOf(req), data));
  },
};
