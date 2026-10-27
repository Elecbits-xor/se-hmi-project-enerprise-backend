import type { Logger } from 'pino';
import type { DbClient } from '../../db/client.js';
import { UNIQUE_VIOLATION, pgErrorOf } from '../../db/errors.js';
import type { DocumentKindSnapshot } from '../../db/schema/index.js';
import {
  DEFAULT_DOCUMENT_KIND,
  type PortalType,
} from '../../shared/constants/constants.js';
import { hashDocumentModel } from '../../shared/pdf/document-hash.js';
import { renderHtmlToPdf } from '../../shared/pdf/render.js';
import {
  attachmentDisposition,
  objectExists,
  presignGetUrl,
  putObject,
} from '../../shared/s3.js';
import type { DocumentKindRepository } from '../document-kind/document-kind.repository.js';
import { createDocumentsRepository } from './documents.repository.js';

/**
 * A server-generated PDF kept in S3 and filed in `documents`, by the rule the PO and PI follow
 * (po-pi.document.service.ts) — so a generated report sits in the org's documents beside the
 * files people uploaded, and in its project's file room when it has one:
 *
 *   hash what the document says (plus the template's version)
 *   its row's stored hash matches (or the record is frozen) AND the S3 object is still there
 *       -> presign and return
 *   otherwise
 *       -> render, store, file, presign
 *
 * The hash lives on the `documents` row (`content_hash`), where the PO and PI keep theirs on the
 * agreement: so the staleness signal is derived from the render input, and no mutation anywhere
 * has to remember to invalidate a file.
 *
 *   ONE row per object, found by its S3 key and updated in place on a re-render. `filekey` is
 *   UNIQUE and the key is fixed per record, so a second insert would collide; and looking the
 *   row up by key rather than by a stored id means a row that exists is always re-adopted.
 *
 *   FROZEN means the record is closed: its stored file is the record and is never rewritten,
 *   even if the template changes. A frozen record with no file or no row still renders, once,
 *   as the PO and PI do.
 *
 *   Shared with the project only on the FIRST generate. Re-sharing on every render would bring
 *   back a share the owner had deliberately revoked.
 */

/** Postgres's name for the `filekey` UNIQUE: the one collision two first renders can have. */
const FILEKEY_CONSTRAINT = 'documents_filekey_unique';

/**
 * The kind a generated PDF is filed under: its own when the platform has it active, Other when
 * the platform has not seeded it or has disabled it, so a generated file is never left
 * unlabelled for a reason its owner did nothing about. A disabled kind is skipped, not used: it
 * has left the picker, and new files should not keep arriving under it.
 *
 * Null only when Other itself is unusable — the last resort a file can still be stored without.
 * Either fallback is logged, because a kind the code names going missing is a platform
 * misconfiguration someone should fix rather than a state to live in.
 */
export const generatedKindSnapshot = async (
  documentKinds: Pick<DocumentKindRepository, 'findByCode'>,
  code: string,
  log?: Logger,
  logContext?: Record<string, unknown>,
): Promise<DocumentKindSnapshot | null> => {
  const findActive = async (candidate: string) => {
    const row = await documentKinds.findByCode(candidate);
    return row?.status === 'active' ? row : undefined;
  };

  const kind =
    (await findActive(code)) ??
    (code === DEFAULT_DOCUMENT_KIND
      ? undefined
      : await findActive(DEFAULT_DOCUMENT_KIND));
  if (kind?.code !== code) {
    log?.warn(
      { ...logContext, kindCode: code, filedAs: kind?.code ?? null },
      'generated pdf kind is missing or disabled; filed under a fallback',
    );
  }
  return kind ? { id: kind.id, code: kind.code, name: kind.name } : null;
};

export type FiledPdf = {
  documentId: string;
  downloadUrl: string;
  filename: string;
  // True when this request rendered the file; false when the stored one was served.
  regenerated: boolean;
};

export const ensureFiledPdf = async (
  deps: { db: DbClient; documentKinds: DocumentKindRepository },
  input: {
    /** Fixed per record, e.g. `ncr-reports/<orgId>/<ncrId>.pdf`. */
    key: string;
    /** What the document says. Hashed; anything that should not trigger a re-render stays out. */
    model: unknown;
    /** Bumped when the template's layout changes, so open records pick the new layout up. */
    templateVersion: number;
    /** The record is closed: serve what is stored whatever it was rendered from. */
    frozen: boolean;
    filename: string;
    /** Builds the HTML. Only called when a render is needed. */
    renderHtml: () => string;
    // `membershipId` null for a render no member asked for directly.
    owner: { orgId: string; portalType: PortalType; membershipId: string | null };
    // A `global_document_kinds` code. One the platform has not seeded, or has disabled, files
    // the row as Other rather than refusing, as for the PO and PI.
    kindCode: string;
    /*
     * The org's own project to put the file in the file room of, and what the share row says it
     * is. Null to keep the file in the org's own documents only.
     */
    share: { projectId: string; note: string } | null;
    log?: Logger;
    logContext?: Record<string, unknown>;
  },
): Promise<FiledPdf> => {
  const { db, documentKinds } = deps;
  const { key, filename, owner, log, logContext } = input;
  const documents = createDocumentsRepository(db);
  const disposition = attachmentDisposition(filename);

  const hash = hashDocumentModel({
    model: input.model,
    templateVersion: input.templateVersion,
  });
  const existing = await documents.findByKey(owner.orgId, owner.portalType, key);

  // Reuse when the stored file is both CURRENT and actually present. A frozen record skips the
  // hash half of that, but still checks the object is there, so a file deleted out from under
  // the row regenerates instead of presigning into a 404.
  const current = input.frozen ? Boolean(existing) : existing?.contentHash === hash;
  if (existing && current && (await objectExists(key))) {
    return {
      documentId: existing.id,
      downloadUrl: await presignGetUrl(key, undefined, disposition),
      filename,
      regenerated: false,
    };
  }

  const pdf = await renderHtmlToPdf(input.renderHtml());
  const location = await putObject({ key, body: pdf, contentType: 'application/pdf' });

  let documentId: string;
  if (existing) {
    await documents.updateGeneratedFile(existing.id, {
      filename,
      filesize: pdf.length,
      contentHash: hash,
    });
    documentId = existing.id;
  } else {
    documentId = await fileNew({ db, documentKinds, documents }, input, {
      location,
      bytes: pdf.length,
      hash,
    });
  }

  log?.info(
    { ...logContext, key, documentId, bytes: pdf.length, frozen: input.frozen },
    'generated a filed pdf',
  );
  return {
    documentId,
    downloadUrl: await presignGetUrl(key, undefined, disposition),
    filename,
    regenerated: true,
  };
};

/**
 * The first filing of an object: the row and its project share in ONE transaction, so a share
 * that fails cannot leave a row behind that every later call would find and never share.
 *
 * Two first renders of the same record race here, and the loser's insert hits the UNIQUE on
 * `filekey`. The winner's row is then the one this object is filed under, so it is adopted rather
 * than surfaced as a 500 to whoever clicked a second time.
 */
const fileNew = async (
  deps: {
    db: DbClient;
    documentKinds: DocumentKindRepository;
    documents: ReturnType<typeof createDocumentsRepository>;
  },
  input: Parameters<typeof ensureFiledPdf>[1],
  file: { location: string; bytes: number; hash: string },
): Promise<string> => {
  const { db, documentKinds, documents } = deps;
  const { owner, share } = input;
  // Resolved per generate rather than cached: the platform can rename a kind, and the snapshot
  // keeps the name the file was filed under at the time.
  const kindSnapshot = await generatedKindSnapshot(
    documentKinds,
    input.kindCode,
    input.log,
    { ...input.logContext, key: input.key },
  );
  try {
    return await db.transaction(async (tx) => {
      const txDocuments = createDocumentsRepository(tx);
      const row = await txDocuments.insert({
        orgId: owner.orgId,
        portalType: owner.portalType,
        uploadedByMembershipId: owner.membershipId,
        kindSnapshot,
        filename: input.filename,
        filetype: 'application/pdf',
        filelocation: file.location,
        filekey: input.key,
        filesize: file.bytes,
        contentHash: file.hash,
      });
      if (share) {
        await txDocuments.createShares(
          {
            documentIds: [row.id],
            sharedByOrgId: owner.orgId,
            projectId: share.projectId,
            sharedByMembershipId: owner.membershipId,
            note: share.note,
            audiences: [{ orgId: owner.orgId, portalType: owner.portalType }],
          },
          tx,
        );
      }
      return row.id;
    });
  } catch (error) {
    const pg = pgErrorOf(error);
    if (pg?.code !== UNIQUE_VIOLATION || pg.constraint !== FILEKEY_CONSTRAINT)
      throw error;
    const winner = await documents.findByKey(owner.orgId, owner.portalType, input.key);
    if (!winner) throw error;
    input.log?.info(
      { ...input.logContext, documentId: winner.id },
      'adopted a generated pdf filed by a concurrent request',
    );
    return winner.id;
  }
};
