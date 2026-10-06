import { Router } from 'express';
import { validateBody } from '../../middleware/validateBody.js';
import { authController } from './auth.controller.js';
import { emailLookupSchema } from './auth.schema.js';

/**
 * Portal-neutral auth routes, mounted at /api/v1/auth — above the three portal
 * trees, not inside one.
 *
 * This is the exception to "everything under /api/v1 belongs to a portal", and the
 * exception is the whole point: the client asks this *before* it has chosen a front
 * door, to find out which doors (and the orgs behind them) exist for an email.Mounting it under
 * `/customer/auth` would have required the caller to already know the answer, and
 * mounting it on all three would have published three endpoints returning the same
 * list — the portal is not an input here.
 *
 * No `withPortal`, so `req.portalType` is unset; nothing on this router may call
 * `portalOf(req)` (it throws 500 by design). Keep that constraint in mind before
 * adding a route here: if a handler needs to know the front door, it belongs on a
 * portal tree instead.
 *
 *   POST /email-lookup     { email }  -> 200 EmailLookupResult
 */
export const authLookupRoutes = Router();

// Public: it's asked before login, to decide which portal to sign in on.
authLookupRoutes.post(
  '/email-lookup',
  validateBody(emailLookupSchema),
  authController.emailLookup,
);
