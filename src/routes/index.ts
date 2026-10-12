import { Router } from 'express';
import { adminRoutes } from './admin/index.js';
import { customerRoutes } from './customer/index.js';
import { neutralRoutes } from './neutral/index.js';
import { platformRoutes } from './platform/index.js';
import { vendorRoutes } from './vendor/index.js';

/**
 * Versioned API router. Almost everything under `/api/v1` belongs to exactly one
 * portal; `/api/v1/auth` is the one deliberate exception (see below).
 *
 * The four front doors are four separate APIs sharing a backend: each tree
 * carries its own auth, `/me`, invitation acceptance, everything. Two trees may
 * mount the *same router* — `/customer/auth/login` and `/vendor/auth/login` will
 * be one shared object mounted twice — but they stay separate endpoints, free to
 * diverge without a conditional in a handler. So sharing happens inside the layers,
 * never at the URL; portal-specific code reads `req.portalType`, which the tree
 * binds, and behaves correctly under whichever tree mounts it.
 *
 * Customer, vendor and platform carry `/auth`; `/admin` carries only the console's org
 * picker, and its people sign in through the customer tree.
 *
 * Above them sits `/auth` — the questions a client must ask *before* it can pick a
 * front door, so they can't be answered from inside one. Only email lookup lives
 * there today; anything that reads `portalOf(req)` belongs on a portal tree, since
 * this group binds no portal (see features/auth/auth.lookup.routes.ts).
 *
 * Deliberately outside: health probes (routes/health.ts, stable path for the LB)
 * and `/api/v1/webhooks/*` (mounted in app.ts — HMAC-authenticated, portal-less,
 * and needs the raw body, so it mounts before the JSON parser).
 */
export const apiV1 = Router();

// Portal-neutral group (its paths carry their own prefix, e.g. /auth) — mounted first so a
// portal prefix can't shadow it. Its own composition root, like the four portals below.
apiV1.use(neutralRoutes);

apiV1.use('/customer', customerRoutes);
apiV1.use('/vendor', vendorRoutes); // auth only — see routes/vendor/index.ts
apiV1.use('/platform', platformRoutes); // auth only — see routes/platform/index.ts
apiV1.use('/admin', adminRoutes); // org picker only — see routes/admin/index.ts
