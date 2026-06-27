import { Router } from 'express';

/**
 * Versioned API router. Everything under `/api/v1` mounts here; feature routers
 * (orgs, users, auth, …) get added as they land:
 *
 *   import { orgRoutes } from './orgs.js';
 *   apiV1.use('/orgs', orgRoutes);
 *
 * Health/readiness probes deliberately live OUTSIDE this prefix (see health.ts)
 * so load balancers and the container can reach them at a stable path.
 */
export const apiV1 = Router();