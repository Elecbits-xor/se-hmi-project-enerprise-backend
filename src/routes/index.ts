import { Router } from 'express';
import { assemblyRoutes } from '../features/assembly/index.js';
import { authRoutes } from '../features/auth/index.js';
import { billingRoutes } from '../features/billing/index.js';
import { bomRoutes } from '../features/bom/index.js';
import { componentSourcingRoutes } from '../features/component-sourcing/index.js';
import { gerberRoutes } from '../features/gerber/index.js';
import {
  invitationOwnerRoutes,
  invitationPublicRoutes,
} from '../features/invitations/index.js';
import { meRoutes } from '../features/me/index.js';
import { mpnRoutes } from '../features/mpn/index.js';
import { paymentRoutes } from '../features/payments/index.js';
import { pnpRoutes } from '../features/pnp/index.js';
import { projectsRoutes } from '../features/projects/index.js';
import { uploadRoutes } from '../features/uploads/index.js';

/**
 * Versioned API router. Everything under `/api/v1` mounts here.
 *
 *  - `/auth/*`            is public (how a user gets a session).
 *  - `/orgs/:orgId/*`     is org-scoped: feature routers nest here so every
 *    request carries the org it acts in, and the auth chain resolves the
 *    caller's membership/role for that specific org.
 *
 * Health/readiness probes deliberately live OUTSIDE this prefix (see health.ts)
 * so load balancers and the container can reach them at a stable path.
 */
export const apiV1 = Router();

apiV1.use('/auth', authRoutes);
apiV1.use('/me', meRoutes);
// Authenticated but not org-scoped: a lookup against the shared components catalog.
apiV1.use('/mpn', mpnRoutes);
// Public, token-based invitation acceptance (invitee has no membership yet).
apiV1.use('/invitations', invitationPublicRoutes);

// Org-scoped feature routers. mergeParams so nested routers see `:orgId`.
const orgScoped = Router({ mergeParams: true });
orgScoped.use('/projects', projectsRoutes);
orgScoped.use('/component-sourcing', componentSourcingRoutes);
orgScoped.use('/assembly', assemblyRoutes);
orgScoped.use('/invitations', invitationOwnerRoutes);
orgScoped.use('/uploads', uploadRoutes);
orgScoped.use('/bom-files', bomRoutes);
orgScoped.use('/gerber-files', gerberRoutes);
orgScoped.use('/pnp-files', pnpRoutes);
orgScoped.use('/payments', paymentRoutes);
// Billing profiles + shipping addresses define their own paths (/billing-profiles,
// /addresses), so mount at the org root.
orgScoped.use(billingRoutes);
apiV1.use('/orgs/:orgId', orgScoped);
