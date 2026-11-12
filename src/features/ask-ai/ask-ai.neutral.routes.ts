import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { askAiController } from './ask-ai.controller.js';

/**
 * The signed-in user's Xoro projects — mounted portal-neutrally at /api/v1/me/ask-ai.
 *
 *   GET /projects   -> 200 AskAiProjectList
 *
 * Neutral by necessity: the customer, vendor and admin layouts all render the widget, and the
 * answer spans every face the person holds — a project one of their orgs owns, or one shared with
 * one of their orgs through an RFQ. Nothing here may call `portalOf(req)`.
 *
 * Authenticated but NOT org-scoped, so `loadMembership` does not run and no permission key gates
 * it: the query is bounded by the caller's own memberships, and it returns ids only.
 */
export const meAskAiRoutes = Router();

meAskAiRoutes.use(authenticate);

meAskAiRoutes.get('/projects', askAiController.listMyProjects);
