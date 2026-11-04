import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import {
  checkPermission,
  loadMembership,
  requireOwner,
} from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { orgTermsController } from './org-terms.controller.js';
import {
  createOrgTermsSchema,
  listOrgTermsQuerySchema,
  updateOrgTermsSchema,
} from './org-terms.schema.js';

/**
 * An organization's terms & conditions — the section it manages them in.
 *
 *   GET    /        the org's sets of this kind (`?status=`, active by default)
 *   POST   /        add a set
 *   GET    /:id     one set
 *   PATCH  /:id     edit it, promote it to default, or retire it — all three
 *
 * **The KIND is derived from the caller's portal**, never sent and never passed in at the mount:
 * a customer buys, so its terms are `purchase` (printed on the PO it raises); a vendor sells, so
 * its terms are `sales` (printed on the PI it issues). `kindFor` in the service does the mapping
 * from `req.membership.portalType`, which is the portal the membership was actually loaded on —
 * so it cannot disagree with the tree the request arrived through. The same rule `chat` follows:
 * derive from the portal, not from which file mounted the router. See note 59 §3.1.
 *
 * **Writes are owner-only, reads are any member.** `requireOwner` rather than `checkPermission`:
 * these would need a new permission key, and there is no longer anything that loads the
 * permission catalogue into a database, so a key-gated route would 403 for everyone. (Before the
 * loader was removed the same was true for a different reason: a pre-existing
 * `perm_customer_inward_verify` gap stopped it running.)
 * Terms are a company commitment, which is what an owner is for. Swapping to a permission key
 * later is a one-line change per route.
 *
 * `mergeParams` so `:orgId` reaches `loadMembership`.
 */
export const orgTermsRoutes = Router({ mergeParams: true });

orgTermsRoutes.use(authenticate, loadMembership);

orgTermsRoutes.get(
  '/',
  checkPermission(PERMISSIONS.ORG_TERM.VIEW),
  validateQuery(listOrgTermsQuerySchema),
  orgTermsController.list,
);
orgTermsRoutes.get(
  '/:id',
  checkPermission(PERMISSIONS.ORG_TERM.VIEW),
  orgTermsController.get,
);

orgTermsRoutes.post(
  '/',
  checkPermission(PERMISSIONS.ORG_TERM.CREATE),
  requireOwner,
  validateBody(createOrgTermsSchema),
  orgTermsController.create,
);
orgTermsRoutes.patch(
  '/:id',
  checkPermission(PERMISSIONS.ORG_TERM.UPDATE),
  requireOwner,
  validateBody(updateOrgTermsSchema),
  orgTermsController.update,
);
