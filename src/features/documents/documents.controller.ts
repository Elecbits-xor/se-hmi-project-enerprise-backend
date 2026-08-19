import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createDocumentsRepository } from './documents.repository.js';
import type { ListDocumentsQuery } from './documents.schema.js';
import { createDocumentsService } from './documents.service.js';

/** Composition root: wire the service with the repository bound to the request-scoped db. */
const service = (req: Request) =>
  createDocumentsService({ repo: createDocumentsRepository(req.db) });

/** The caller's own org, from the membership `loadMembership` resolved — never a client
 *  field, so a caller only ever reaches their own org's files. */
const callerOrgId = (req: Request): string => {
  if (!req.membership) throw createError(403, 'No organization membership');
  return req.membership.orgId;
};

/** Path-param document id, validated before it reaches a query. */
const documentId = (req: Request): string => {
  const { id } = req.params;
  if (!isUuid(id)) throw createError(400, 'Invalid document id');
  return id;
};

/**
 * HTTP layer for the general document store. The route chain has authenticated the caller,
 * loaded their membership (the org scope) and validated the query/body — so here we read the
 * caller's org from the membership and delegate.
 *
 * Read-only: files arrive through the shared pipeline (POST /uploads/document), which is
 * also what records BOM / Gerber / PnP uploads in this table, and they leave through
 * DELETE /uploads/:fileType.
 */
export const documentsController = {
  listDocuments: async (req: Request, res: Response): Promise<void> => {
    const query: ListDocumentsQuery = res.locals.query;
    res.json(await service(req).listDocuments(callerOrgId(req), query));
  },

  getDocument: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).getDocument(callerOrgId(req), documentId(req)));
  },
};
