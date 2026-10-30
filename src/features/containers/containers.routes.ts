import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { containersController } from './containers.controller.js';
import {
  createContainerSchema,
  listContainersQuerySchema,
  updateContainerSchema,
} from './containers.schema.js';

/**
 * Container routes (mounted at /{portal}/orgs/:orgId/containers).
 *
 *   POST  /                create — registers an EMPTY carrier
 *   GET   /                list, filtered by type, location, building and status
 *   GET   /:id             one container
 *   PATCH /:id             edit, relocate, retire
 *
 * A feature of its own rather than part of `facilities`, which owns the geography (plants,
 * warehouses and the zone → aisle → rack → shelf → bin grid). Every level of that grid is WHERE
 * something is and cannot move; a carrier moves and takes its identity with it, which is why it is
 * addressed by its own code and not by walking down from a warehouse in the path.
 *
 * Mounted on BOTH the customer and vendor trees, for the reason facilities and storage are: a tray
 * belongs to the org, not to a face of it, and nothing below reads `req.portalType`.
 *
 * There is no DELETE. Receiving history names the carrier material arrived in, so
 * `status: 'disabled'` is how a cracked tray or a returned reel leaves service — it stops the
 * carrier being used for anything new and leaves what happened intact.
 *
 * NOT YET PERMISSION-GATED: a caller must be authenticated and a member of the org in the path,
 * but there is no `checkPermission` here, because the `facility-container:*` keys do not exist in
 * the catalogue yet. Gating it needs the key in `shared/constants/permissions.ts`, its route
 * mapping in `features/permissions/permissions.constants.ts`, the seed entry (with Standard
 * Access), and a `db:seed-permissions` run — all four together, since a key gated before it is
 * seeded denies everyone. Its five sibling levels in `storage.routes.ts` are gated; this is the
 * one gap.
 *
 * `mergeParams` so `:orgId` from the parent mount reaches loadMembership.
 */
export const containersRoutes = Router({ mergeParams: true });

containersRoutes.use(authenticate, loadMembership);

containersRoutes.post(
  '/',
  checkPermission(PERMISSIONS.CONTAINER.CREATE),
  validateBody(createContainerSchema),
  containersController.createContainer,
);

containersRoutes.get(
  '/',
  checkPermission(PERMISSIONS.CONTAINER.VIEW),
  validateQuery(listContainersQuerySchema),
  containersController.listContainers,
);

containersRoutes.get(
  '/:id',
  checkPermission(PERMISSIONS.CONTAINER.VIEW),
  containersController.getContainer,
);

containersRoutes.patch(
  '/:id',
  checkPermission(PERMISSIONS.CONTAINER.UPDATE),
  validateBody(updateContainerSchema),
  containersController.updateContainer,
);
