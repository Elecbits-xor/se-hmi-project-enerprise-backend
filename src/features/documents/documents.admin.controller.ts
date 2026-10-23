import type { Request, Response } from 'express';
import createError from 'http-errors';
import type { ListAdminDocumentsQuery } from './documents.admin.schema.js';
import { createAdminDocumentsService } from './documents.admin.service.js';
import { createDocumentsRepository } from './documents.repository.js';

/** Composition root: wire the service with the repository bound to the request-scoped db. */
const service = (req: Request) =>
  createAdminDocumentsService({ repo: createDocumentsRepository(req.db) });

/**
 * HTTP layer for the admin console's document list. The route chain has authenticated the
 * caller and resolved which faces of `:orgId` it may read (`loadFaceMemberships`); the org and
 * the faces come from those memberships, never from the client.
 */
export const adminDocumentsController = {
  listDocuments: async (req: Request, res: Response): Promise<void> => {
    const query: ListAdminDocumentsQuery = res.locals.query;
    const memberships = req.faceMemberships;
    if (!memberships?.length) throw createError(403, 'No organization membership');
    res.json(
      await service(req).listDocuments(
        memberships[0].orgId,
        memberships.map((m) => m.portalType),
        query,
      ),
    );
  },
};
