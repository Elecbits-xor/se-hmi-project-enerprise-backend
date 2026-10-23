import createError from 'http-errors';
import type { PortalType } from '../../shared/constants/constants.js';
import { createDocumentAccess } from './documents.access.js';
import { sideOfFace, toAdminDocument } from './documents.admin.dto.js';
import type {
  AdminDocumentList,
  ListAdminDocumentsQuery,
} from './documents.admin.schema.js';
import { toDocument, toSharedDocument } from './documents.dto.js';
import type { DocumentsRepository } from './documents.repository.js';
import type { DocumentSharedWith } from './documents.schema.js';
import { createDocumentsService } from './documents.service.js';

/**
 * The admin console's document list: one org's two faces read as one list.
 *
 * The portal service answers for one face; this answers for the set of faces the caller may
 * read (`loadFaceMemberships` has already judged each on its own grants). Three cases:
 *
 *   project named  — a project sits on one face only (an org cannot send an RFQ to itself),
 *                    so the face that can reach it is found and the portal service answers.
 *   shared with me — every share addressed to any of those faces, newest first.
 *   my drive       — the org's own library on any of those faces.
 *
 * Paging is real across both faces: the merged cases are single queries over a face set, not
 * two lists stitched together in memory.
 */
export const createAdminDocumentsService = (deps: { repo: DocumentsRepository }) => {
  const { repo } = deps;
  const access = createDocumentAccess({ repo });
  const portal = createDocumentsService({ repo });

  // The audience preview for a page of owned rows, in one query. Same rule as the portal list:
  // every id gets an entry, so an owned file nobody has reads as `{ orgs: [], total: 0 }`.
  const sharedWithFor = async (
    orgId: string,
    documentIds: string[],
  ): Promise<Map<string, DocumentSharedWith>> => {
    const previews = await repo.listSharePreviews({ sharedByOrgId: orgId, documentIds });
    const byDocument = new Map<string, DocumentSharedWith>(
      documentIds.map((id) => [id, { orgs: [], total: 0 }]),
    );
    for (const row of previews) {
      const entry = byDocument.get(row.documentId);
      if (!entry) continue; // cannot happen: the query is keyed on these very ids
      entry.orgs.push({ id: row.orgId, name: row.orgName });
      entry.total = row.total;
    }
    return byDocument;
  };

  // The one face that can reach the project, or a 404 — the same answer either portal tree
  // gives an org with no business on it.
  const faceForProject = async (
    orgId: string,
    faces: readonly PortalType[],
    projectId: string,
  ): Promise<PortalType> => {
    for (const portalType of faces) {
      try {
        await access.assertCanAccessProject({ orgId, portalType }, projectId);
        return portalType;
      } catch (err) {
        if (!createError.isHttpError(err) || err.status !== 404) throw err;
      }
    }
    throw createError(404, 'Project not found');
  };

  const listDocuments = async (
    orgId: string,
    grantedFaces: readonly PortalType[],
    query: ListAdminDocumentsQuery,
  ): Promise<AdminDocumentList> => {
    const { side, projectId, source, kind, search, sort, limit, offset } = query;

    const faces = side
      ? grantedFaces.filter((face) => sideOfFace(face) === side)
      : grantedFaces;
    if (faces.length === 0) {
      throw createError(403, 'You do not have access to this side of the organization');
    }

    if (projectId) {
      const face = await faceForProject(orgId, faces, projectId);
      const page = await portal.listDocuments(orgId, face, query);
      return {
        documents: page.documents.map((doc) => toAdminDocument(doc, face)),
        pagination: page.pagination,
      };
    }

    // Files shared IN reached a face of their own, which the share row names. Who else holds
    // someone else's file is not ours to enumerate, so these carry no audience.
    if (source === 'received') {
      const { rows, total } = await repo.listShares({
        audienceOrgId: orgId,
        audiencePortal: faces,
        source: 'received',
        kind,
        search,
        sort,
        limit,
        offset,
      });
      return {
        documents: rows.map((r) =>
          toAdminDocument(toSharedDocument(r, null), r.audiencePortal),
        ),
        pagination: { total, limit, offset },
      };
    }

    const { rows, total } = await repo.list({
      orgId,
      portalType: faces,
      kind,
      search,
      sort,
      limit,
      offset,
    });
    const sharedWith = await sharedWithFor(
      orgId,
      rows.map((r) => r.id),
    );
    return {
      documents: rows.map((r) =>
        toAdminDocument(toDocument(r, sharedWith.get(r.id) ?? null), r.portalType),
      ),
      pagination: { total, limit, offset },
    };
  };

  return { listDocuments };
};

export type AdminDocumentsService = ReturnType<typeof createAdminDocumentsService>;
