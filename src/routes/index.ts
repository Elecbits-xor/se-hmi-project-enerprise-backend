import { Router } from 'express';
import { customerRoutes } from './customer/index.js';
import { platformRoutes } from './platform/index.js';
import { vendorRoutes } from './vendor/index.js';

/**
 * Versioned API router. Everything under `/api/v1` belongs to exactly one portal —
 * there is no portal-neutral group.
 *
 * The three front doors are three separate APIs sharing a backend: each tree
 * carries its own auth, `/me`, invitation acceptance, everything. Two trees may
 * mount the *same router* — `/customer/auth/login` and `/vendor/auth/login` will
 * be one shared object mounted twice — but they stay separate endpoints, free to
 * diverge without a conditional in a handler. So sharing happens inside the layers,
 * never at the URL; portal-specific code reads `req.portalType`, which the tree
 * binds, and behaves correctly under whichever tree mounts it.
 *
 * Only `/customer` is built out; the other two are placeholders.
 *
 * Deliberately outside: health probes (routes/health.ts, stable path for the LB)
 * and `/api/v1/webhooks/*` (mounted in app.ts — HMAC-authenticated, portal-less,
 * and needs the raw body, so it mounts before the JSON parser).
 */
export const apiV1 = Router();

apiV1.use('/customer', customerRoutes);
apiV1.use('/vendor', vendorRoutes); // placeholder — see routes/vendor/index.ts
apiV1.use('/platform', platformRoutes); // placeholder — see routes/platform/index.ts
