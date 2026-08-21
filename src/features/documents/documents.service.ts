import createError from 'http-errors';
import { presignGetUrl } from '../../shared/s3.js';
import type { PortalType } from '../../shared/constants/constants.js';
import { toDocument, toDocumentDetail } from './documents.dto.js';
import type { DocumentsRepository } from './documents.repository.js';
import type {
  DocumentDetail,
  DocumentList,
  ListDocumentsQuery,
} from './documents.schema.js';

/**
 * Business logic for the general document store.
 *
 * Two callers, deliberately: the shared upload pipeline writes and removes rows here for
 * EVERY upload (so a BOM or Gerber has a row alongside its own typed one), and the
 * documents routes read them. Both go through this service, so every write to `documents`
 * is in one place — and every write arrives from the pipeline, which is what keeps a
 * document and the typed row that shares its id in step.
 *
 * Dependencies injected (the controller binds the repo to the request db, the pipeline
 * binds it to its transaction), so the service stays pure orchestration.
 */

export const createDocumentsService = (deps: { repo: DocumentsRepository }) => {
  const { repo } = deps;

  /**
   * Record a stored object (called by the upload pipeline, inside the transaction that also
   * writes the type's own table). `kind` defaults to the upload type's name, so a typed
   * upload is labelled 'bom' and only a general document carries a caller-chosen label.
   *
   * Returns the new id, which the typed tables reuse as their own primary key — this row is
   * the supertype, so it must be written first and its identity handed down.
   */
  const recordUpload = async (input: {
    orgId: string;
    portalType: PortalType;
    membershipId: string;
    projectId?: string;
    kind: string;
    filename: string;
    filetype: string;
    location: string;
    key: string;
    size: number;
  }): Promise<string> => {
    const row = await repo.insert({
      orgId: input.orgId,
      portalType: input.portalType,
      projectId: input.projectId ?? null,
      uploadedByMembershipId: input.membershipId,
      kind: input.kind,
      filename: input.filename,
      filetype: input.filetype,
      filelocation: input.location,
      filekey: input.key,
      filesize: input.size,
    });
    return row.id;
  };

  /**
   * Drop the rows for the given S3 keys and report which ones were really removed (called by
   * the upload pipeline's delete path). The face is omitted only by god-mode, which may act
   * on either side — see the repository. The returned list is what the pipeline then acts on,
   * so a key belonging to the org's other face reaches neither the typed tables nor S3.
   */
  const removeByKeys = async (
    orgId: string,
    keys: string[],
    portalType?: PortalType,
  ): Promise<string[]> => repo.deleteByKeys(orgId, keys, portalType);

  /** Attach claimed files to the project that claimed them (called from the project-create
   *  transaction, so the mirror lands or rolls back with the claim itself). */
  const attachToProject = async (
    orgId: string,
    projectId: string,
    keys: string[],
  ): Promise<void> => {
    await repo.attachToProject(orgId, projectId, keys);
  };

  /** A page of the org's documents, newest first. Includes the mirrored BOM/Gerber/PnP rows
   *  — that single list being the whole point of the table. */
  const listDocuments = async (
    orgId: string,
    portalType: PortalType,
    query: ListDocumentsQuery,
  ): Promise<DocumentList> => {
    const { projectId, kind, search, limit, offset } = query;
    const { rows, total } = await repo.list({
      orgId,
      portalType,
      projectId,
      kind,
      search,
      limit,
      offset,
    });
    return { documents: rows.map(toDocument), pagination: { total, limit, offset } };
  };

  /** One document plus a short-lived presigned download URL. */
  const getDocument = async (
    orgId: string,
    portalType: PortalType,
    id: string,
  ): Promise<DocumentDetail> => {
    const row = await repo.findById(orgId, portalType, id);
    if (!row) throw createError(404, 'Document not found');
    return toDocumentDetail(row, await presignGetUrl(row.filekey));
  };

  return {
    recordUpload,
    removeByKeys,
    attachToProject,
    listDocuments,
    getDocument,
  };
};

export type DocumentsService = ReturnType<typeof createDocumentsService>;
