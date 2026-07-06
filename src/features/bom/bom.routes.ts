import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership } from '../../middleware/authorize.js';
import { bomController } from './bom.controller.js';

/**
 * BOM file routes (mounted at /api/v1/orgs/:orgId/bom-files). Members of the org
 * fetch a BOM file and its parsed JSON (uploading is done via the generic
 * /uploads/:fileType endpoint).
 *
 *   GET /:id   -> 200 BomFile  (file details + extracted/updated BOM)
 */
export const bomRoutes = Router({ mergeParams: true });
bomRoutes.use(authenticate, loadMembership);
bomRoutes.get('/:id', bomController.getBomFile);
