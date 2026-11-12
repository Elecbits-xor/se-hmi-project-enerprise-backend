import type { Request, Response } from 'express';
import createError from 'http-errors';
import type { PortalType } from '../../shared/constants/constants.js';
import { isUuid } from '../../shared/helpers/helpers.js';
import { inlineDisposition } from '../../shared/s3.js';
import { documentEvents } from '../notifications/emitters/documents.emitter.js';
import { withNotifications } from '../notifications/withNotifications.js';
import { createDocumentsRepository } from './documents.repository.js';
import type {
  CreateDocumentSharesInput,
  GetDocumentQuery,
  ListDocumentsQuery,
} from './documents.schema.js';
import { createDocumentsService } from './documents.service.js';

/** Composition root: wire the service with the repository bound to the request-scoped db. */
const service = (req: Request) =>
  withNotifications(
    createDocumentsService({ repo: createDocumentsRepository(req.db) }),
    documentEvents,
  );

/**
 * The caller's own org AND face, from the membership `loadMembership` resolved — never a
 * client field. The face is half the scope, not decoration: one company can hold both, and
 * its vendor-side files must not be reachable from the customer tree or the reverse.
 */
const callerScope = (req: Request): { orgId: string; portalType: PortalType } => {
  if (!req.membership) throw createError(403, 'No organization membership');
  return { orgId: req.membership.orgId, portalType: req.membership.portalType };
};

/**
 * The same caller, plus the membership id a write has to record. Kept apart from
 * `callerScope` rather than folded into it: the reads have no use for the member, and
 * widening them would hand every read a field it ignores.
 */
const callerActor = (
  req: Request,
): { orgId: string; portalType: PortalType; membershipId: string } => {
  if (!req.membership) throw createError(403, 'No organization membership');
  const { orgId, portalType, membershipId } = req.membership;
  return { orgId, portalType, membershipId };
};

/** Path-param document id, validated before it reaches a query. */
const documentId = (req: Request): string => {
  const { id } = req.params;
  if (!isUuid(id)) throw createError(400, 'Invalid document id');
  return id;
};

/** Path-param share id, same treatment. */
const shareId = (req: Request): string => {
  const { shareId: id } = req.params;
  if (!isUuid(id)) throw createError(400, 'Invalid share id');
  return id;
};

/**
 * HTTP layer for the general document store. The route chain has authenticated the caller,
 * loaded their membership (the org scope) and validated the query/body — so here we read the
 * caller's org from the membership and delegate.
 *
 * Files still arrive through the shared pipeline (POST /uploads/document), which is also
 * what records BOM / Gerber / PnP uploads in this table, and leave through
 * DELETE /uploads/:fileType. What is writable here is not the file but its AUDIENCE: which
 * projects it sits on and which orgs can see it there.
 */
export const documentsController = {
  listDocuments: async (req: Request, res: Response): Promise<void> => {
    const query: ListDocumentsQuery = res.locals.query;
    const { orgId, portalType } = callerScope(req);
    res.json(await service(req).listDocuments(orgId, portalType, query));
  },

  getDocument: async (req: Request, res: Response): Promise<void> => {
    const query: GetDocumentQuery = res.locals.query;
    const { orgId, portalType } = callerScope(req);
    res.json(
      await service(req).getDocument(
        orgId,
        portalType,
        documentId(req),
        query.disposition,
      ),
    );
  },

  // Rendered in place, so served inline; `private` because the bytes are behind auth and must
  // not land in a shared cache.
  getDocumentContent: async (req: Request, res: Response): Promise<void> => {
    const { orgId, portalType } = callerScope(req);
    const id = documentId(req);
    const file = await service(req).getDocumentContent(orgId, portalType, id);
    req.log.debug(
      { documentId: id, bytes: file.bytes.length },
      'document content served',
    );
    res
      .status(200)
      .set({
        'Content-Type': file.filetype || 'application/octet-stream',
        'Content-Disposition': inlineDisposition(file.filename),
        'Cache-Control': 'private, max-age=300',
      })
      .send(file.bytes);
  },

  shareDocument: async (req: Request, res: Response): Promise<void> => {
    const body: CreateDocumentSharesInput = req.body;
    const actor = callerActor(req);
    const id = documentId(req);
    const shares = await service(req).shareDocument(actor, id, body);
    // The one outward disclosure in this feature, so it is worth being able to answer "who
    // handed this vendor that file" months later. Ids only — a filename can itself give away
    // what a project is doing.
    req.log.info(
      {
        documentId: id,
        projectId: body.projectId,
        audienceOrgIds: body.audienceOrgIds,
        sharedByOrgId: actor.orgId,
        membershipId: actor.membershipId,
      },
      'document shared',
    );
    res.status(201).json(shares);
  },

  listDocumentShares: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).listDocumentShares(callerActor(req), documentId(req)));
  },

  revokeShare: async (req: Request, res: Response): Promise<void> => {
    const actor = callerActor(req);
    const id = shareId(req);
    await service(req).revokeShare(actor, id);
    // The other half of the disclosure trail: when access ended, not only when it started.
    req.log.info(
      { shareId: id, sharedByOrgId: actor.orgId, membershipId: actor.membershipId },
      'document share revoked',
    );
    res.status(204).end();
  },
};
