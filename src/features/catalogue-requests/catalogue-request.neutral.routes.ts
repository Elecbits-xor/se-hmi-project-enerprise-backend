import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadOrgMembership } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { catalogueRequestController } from './catalogue-request.controller.js';
import {
  createCatalogueRequestSchema,
  listCatalogueRequestsQuerySchema,
} from './catalogue-request.schema.js';

/**
 * The organization's side of catalogue requests, mounted portal-neutrally at
 * /api/v1/orgs/:orgId/catalogue-requests.
 *
 *   POST /   ask the platform for a unit or a packaging the lists do not have
 *   GET  /   this org's requests and where they stand (filter by `kind`, `status`)
 *
 * ONE endpoint for both catalogues, discriminated on `kind` in the body: the ask is the same
 * conversation whichever list it is for, and an org has one place to make it.
 *
 * Neutral because the lists are the same from either face: nothing here reads `portalOf(req)`. No
 * permission key either — permissions are granted per face and these routes have none, so the gate
 * is membership in the org, through whichever face the caller holds (loadOrgMembership). Asking is
 * low-risk by design: staff review every request before anything reaches a list.
 *
 * `mergeParams` so `:orgId` from the mount reaches loadOrgMembership.
 */
export const catalogueRequestRoutes = Router({ mergeParams: true });

catalogueRequestRoutes.use(authenticate, loadOrgMembership);

catalogueRequestRoutes.post(
  '/',
  validateBody(createCatalogueRequestSchema),
  catalogueRequestController.create,
);

catalogueRequestRoutes.get(
  '/',
  validateQuery(listCatalogueRequestsQuerySchema),
  catalogueRequestController.listForOrg,
);
