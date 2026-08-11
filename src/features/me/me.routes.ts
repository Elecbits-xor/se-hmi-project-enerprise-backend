import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { meController } from './me.controller.js';
import { loadMembership } from '../../middleware/authorize.js';

/**
 * `/me` route (mounted at /api/v1/customer/me).
 *
 *   GET /   -> 200 MeProfile
 *
 * Authenticated but NOT org-scoped: it lists every org the caller belongs to, each
 * tagged with its own portalType, so the client can discover its org ids/roles
 * after login. Only `authenticate` runs — there's no single org in context.
 */
export const meRoutes = Router();

meRoutes.get('/', authenticate, loadMembership, meController.getMe);
