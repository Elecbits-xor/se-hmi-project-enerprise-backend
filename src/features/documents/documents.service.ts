import createError from 'http-errors';
import type { DbClient } from '../../db/client.js';
import type { DocumentKindSnapshot } from '../../db/schema/index.js';
import {
  attachmentDisposition,
  getObjectBuffer,
  presignGetUrl,
} from '../../shared/s3.js';
import type { PortalType } from '../../shared/constants/constants.js';
import { createDocumentAccess } from './documents.access.js';
import {
  toDocument,
  toDocumentDetail,
  toShare,
  toSharedDocument,
  toSharedDocumentDetail,
} from './documents.dto.js';
import type { DocumentsRepository } from './documents.repository.js';
import type {
  CreateDocumentSharesInput,
  DocumentDetail,
  DocumentList,
  DocumentShareList,
  DocumentSharedWith,
  GetDocumentQuery,
  ListDocumentsQuery,
} from './documents.schema.js';

/**
 * Who is acting on a share, resolved server-side from the membership. An object rather than
 * three positional arguments: `(orgId, portalType, membershipId, documentId, …)` puts two
 * interchangeable strings side by side, and swapping them would typecheck.
 */
type ShareActor = {
  orgId: string;
  portalType: PortalType;
  membershipId: string;
};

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
  // Derived from the injected repo rather than injected itself: the gate has no state and no
  // dependency the service does not already hold, and stubbing the repo's two lookups is
  // still enough to test either of them.
  const access = createDocumentAccess({ repo });

  /**
   * The audience preview for a page of OWNED documents, as a lookup the mappers can read.
   *
   * One query for the whole page (`listSharePreviews`), not one per row — the alternative is
   * an N+1 that grows with the page size, and the client's alternative is worse still: a call
   * to `GET /{id}/shares` per row.
   *
   * Every id gets an entry, including the ones with no grants: a file nobody has yet is
   * `{ orgs: [], total: 0 }`, which is a true statement about an owned file. Null is reserved
   * for "not yours to ask about", and only the shared-in paths use it.
   *
   * `projectId` is passed through in project mode so the preview names only the orgs that
   * hold the file ON that project — see `listSharePreviews`.
   */
  const sharedWithFor = async (
    ownerOrgId: string,
    documentIds: string[],
    projectId?: string,
  ): Promise<Map<string, DocumentSharedWith>> => {
    const previews = await repo.listSharePreviews({
      sharedByOrgId: ownerOrgId,
      documentIds,
      projectId,
    });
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

  /**
   * Record a stored object (called by the upload pipeline, inside the transaction that also
   * writes the type's own table). `kind` defaults to the upload type's name, so a typed
   * upload is labelled 'bom' and only a general document carries a caller-chosen label.
   *
   * Returns the new id, which the typed tables reuse as their own primary key — this row is
   * the supertype, so it must be written first and its identity handed down.
   *
   * When `projectId` is given, the file lands on that project as a SELF-share: the document
   * row no longer carries a project, so without this second write the upload would be
   * invisible on the project it was uploaded to. Only a self-share (docs/26 D1) — putting it
   * in front of anyone else is the explicit act of sharing, never a side effect of uploading.
   * Both writes are on the same `repo`, which the pipeline has already bound to its
   * transaction, so a file nothing can reach cannot survive a failure here.
   */
  const recordUpload = async (input: {
    orgId: string;
    portalType: PortalType;
    membershipId: string | null;
    projectId?: string;
    kindSnapshot: DocumentKindSnapshot | null;
    filename: string;
    filetype: string;
    location: string;
    key: string;
    size: number;
  }): Promise<string> => {
    const actor = { orgId: input.orgId, portalType: input.portalType };
    // Before the insert: an upload naming a project the caller cannot reach must fail before
    // it writes anything, not leave an orphan row behind.
    const audiences = input.projectId
      ? (await access.prepareShare(actor, input.projectId, [input.orgId])).audiences
      : [];

    const row = await repo.insert({
      orgId: input.orgId,
      portalType: input.portalType,
      uploadedByMembershipId: input.membershipId,
      kindSnapshot: input.kindSnapshot,
      filename: input.filename,
      filetype: input.filetype,
      filelocation: input.location,
      filekey: input.key,
      filesize: input.size,
    });

    if (input.projectId) {
      await repo.createShares({
        documentIds: [row.id],
        sharedByOrgId: input.orgId,
        projectId: input.projectId,
        sharedByMembershipId: input.membershipId,
        audiences,
      });
    }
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

  /**
   * A page of documents, newest first. `projectId` picks which question is being asked, and
   * they are different questions against different tables (docs/26 §4.1):
   *
   *   without — the org's own library on this face: everything it uploaded, the mirrored
   *             BOM/Gerber/PnP rows included, plus the org-level papers (KYC) that belong to
   *             no project at all.
   *   with    — that project's file room, read from `document_shares`. It cannot be a filter
   *             on the library: the rows a vendor or platform put there belong to THEIR org
   *             and would never match `org_id = me`.
   *
   * The project branch is gated, because naming a project is a cross-org read — the same
   * gate the write path uses, so who may look and who may attach cannot drift apart.
   */
  const listDocuments = async (
    orgId: string,
    portalType: PortalType,
    query: ListDocumentsQuery,
  ): Promise<DocumentList> => {
    const { projectId, source, kind, search, sort, limit, offset } = query;

    // Both share-driven questions in one branch: one project's room, or — with no project
    // named — every file shared IN, across all of them. Only the project case is gated;
    // `source=received` needs no project check because each row is already addressed to this
    // org. `source=owned` without a project is the library, so it falls through: the org's own
    // files are the same set either way, and reading them from `documents` keeps the org-level
    // papers, which sit on no project and so have no share row.
    //
    // Omitting `source` means MINE, never a mix. The client is two tabs — "my drive" and
    // "shared with me" — each with its own project filter, so a list holding both would
    // belong to neither. It also means a caller that forgets the parameter sees only its own
    // files, which is the safe direction to be wrong in.
    if (projectId || source === 'received') {
      if (projectId) {
        await access.assertCanAccessProject({ orgId, portalType }, projectId);
      }
      const { rows, total } = await repo.listShares({
        audienceOrgId: orgId,
        audiencePortal: portalType,
        projectId,
        source: source ?? 'owned',
        kind,
        search,
        sort,
        limit,
        offset,
      });
      // The audience preview belongs to the owner, so it is built for `owned` and withheld
      // on `received`. Scoped to this project: on a project's screen, "who has this file"
      // means who has it HERE — naming a vendor from another project would read as a leak.
      const sharedWith =
        source === 'received'
          ? undefined
          : await sharedWithFor(
              orgId,
              rows.map((r) => r.id),
              projectId,
            );
      return {
        documents: rows.map((r) => toSharedDocument(r, sharedWith?.get(r.id) ?? null)),
        pagination: { total, limit, offset },
      };
    }

    const { rows, total } = await repo.list({
      orgId,
      portalType,
      kind,
      search,
      sort,
      limit,
      offset,
    });
    // Library mode: every row is this org's, so every row carries its audience. No project
    // to scope by, so the preview spans every project the file sits on.
    const sharedWith = await sharedWithFor(
      orgId,
      rows.map((r) => r.id),
    );
    return {
      documents: rows.map((r) => toDocument(r, sharedWith.get(r.id) ?? null)),
      pagination: { total, limit, offset },
    };
  };

  /**
   * One document plus a short-lived presigned download URL — the org's own, or one shared
   * with it.
   *
   * Ownership is tried first so a file always resolves as its owner's, even when that org
   * has also shared it somewhere: the answer should not change shape because of who else can
   * see it. Failing that, any share naming this org is enough; the share row IS the grant, so
   * no project has to be named and no gate consulted.
   *
   * Revoking a share stops the NEXT download, not one already handed out — a presigned URL
   * lives until it expires and S3 cannot recall it. Its lifetime is the bound.
   */
  const getDocument = async (
    orgId: string,
    portalType: PortalType,
    id: string,
    disposition?: GetDocumentQuery['disposition'],
  ): Promise<DocumentDetail> => {
    // Signed into the link, so a download button saves the file instead of opening it.
    const sign = (row: { filekey: string; filename: string }) =>
      presignGetUrl(
        row.filekey,
        undefined,
        disposition === 'attachment' ? attachmentDisposition(row.filename) : undefined,
      );

    const owned = await repo.findById(orgId, portalType, id);
    if (owned) return toDocumentDetail(owned, await sign(owned));

    const shared = await repo.findSharedById(orgId, portalType, id);
    if (!shared) throw createError(404, 'Document not found');
    return toSharedDocumentDetail(shared, await sign(shared));
  };

  /**
   * The bytes of one document the caller can see, for the screens that render a file in place
   * — a PDF viewer, the Gerber and STEP renderers — rather than download it.
   *
   * Those renderers fetch from the browser, and the bucket answers no CORS, so a presigned URL
   * is unreadable to them: the bytes come through the API, which the portal's origin can
   * already reach. Same access rule as `getDocument`, owned first and then shared, so this can
   * never show a file that the download link would refuse.
   */
  const getDocumentContent = async (
    orgId: string,
    portalType: PortalType,
    id: string,
  ): Promise<{ filename: string; filetype: string; bytes: Buffer }> => {
    const row =
      (await repo.findById(orgId, portalType, id)) ??
      (await repo.findSharedById(orgId, portalType, id));
    if (!row) throw createError(404, 'Document not found');
    return {
      filename: row.filename,
      filetype: row.filetype,
      bytes: await getObjectBuffer(row.filekey),
    };
  };

  /**
   * The caller's own document, or a 404. Every share path starts here: only the org that
   * owns a file may put it in front of anyone, or see and withdraw who already has it.
   *
   * `document_shares_document_fk` already makes an unowned share impossible — it pairs the
   * document with its org against `uq_documents_id_org` — but a constraint violation is a
   * 500. This turns the same rule into the answer the caller should get, and the FK stays as
   * the thing that makes it true whatever a service forgets.
   */
  const requireDocumentOwner = async (
    actor: ShareActor,
    documentId: string,
  ): Promise<void> => {
    const row = await repo.findById(actor.orgId, actor.portalType, documentId);
    if (!row) throw createError(404, 'Document not found');
  };

  /**
   * Place an owned file on a project for one or more audience orgs.
   *
   * Returns the file's WHOLE audience, not only the rows just written: the same envelope the
   * list returns, so a client renders the new state without a second call. Re-sharing to an
   * audience that already has it is an upsert, so this is safe to repeat.
   */
  const shareDocument = async (
    actor: ShareActor,
    documentId: string,
    input: CreateDocumentSharesInput,
  ): Promise<DocumentShareList> => {
    await requireDocumentOwner(actor, documentId);
    const { audiences } = await access.prepareShare(
      actor,
      input.projectId,
      input.audienceOrgIds,
    );
    await repo.createShares({
      documentIds: [documentId],
      sharedByOrgId: actor.orgId,
      projectId: input.projectId,
      sharedByMembershipId: actor.membershipId,
      note: input.note ?? null,
      audiences,
    });
    return {
      shares: (await repo.listSharesForDocument(actor.orgId, documentId)).map(toShare),
    };
  };

  /**
   * Share one chat message's attachments onto the thread's project, inside the transaction that
   * is writing the message itself.
   *
   * Chat is the only caller, and it arrives with a proof the share routes do not have: every id
   * here came through `resolveAttachment`, which required the chat-attachment key prefix AND a
   * `findByKey(senderOrg, senderFace, key)` hit. Ownership is therefore already established,
   * which is why this skips the `requireDocumentOwner` that `shareDocument` runs. It stays safe
   * even if a later caller forgets that precondition: `document_shares_document_fk` pairs
   * (document_id, shared_by_org_id), so the database itself refuses a share of a file the sharer
   * does not own.
   *
   * What it does NOT skip is `prepareShare`. The audience must still be legal for this project,
   * and that check is the whole anti-leak guarantee — it is what stops a vendor's attachment
   * reaching anyone but the customer. If it throws, the caller's transaction rolls back and the
   * message is not sent either, which is the right outcome: a message whose attachment nobody
   * can reach is worse than a failed send.
   *
   * `tx` is required rather than optional. The shares and the message they belong to land
   * together or not at all — a file appearing in a file room with no message that sent it would
   * be unexplainable from the UI.
   */
  const shareFromChat = async (
    actor: ShareActor,
    input: {
      documentIds: readonly string[];
      projectId: string;
      audienceOrgIds: readonly string[];
      note?: string | null;
    },
    tx: DbClient,
  ): Promise<void> => {
    if (input.documentIds.length === 0) return;
    const { audiences } = await access.prepareShare(
      actor,
      input.projectId,
      input.audienceOrgIds,
    );
    await repo.createShares(
      {
        documentIds: input.documentIds,
        sharedByOrgId: actor.orgId,
        projectId: input.projectId,
        sharedByMembershipId: actor.membershipId,
        note: input.note ?? null,
        audiences,
      },
      tx,
    );
  };

  /**
   * Withdraw one grant. Scoped to the org that GRANTED it, so a recipient cannot delete its
   * own access away and no org can revoke another's. The file is untouched — it stays in its
   * owner's library, which is why the share is a row of its own and not a column.
   *
   * Routed through `requireDocumentOwner` so the caller's FACE is checked too, not just its
   * org. Every other path here is bounded by (org, portal); without this a two-faced
   * company's vendor side could revoke, blind and by id, a grant its customer side made —
   * one it cannot see, list, or have created.
   */
  const revokeShare = async (actor: ShareActor, shareId: string): Promise<void> => {
    const share = await repo.findShareById(actor.orgId, shareId);
    if (!share) throw createError(404, 'Share not found');
    await requireDocumentOwner(actor, share.documentId);

    const removed = await repo.deleteShare(actor.orgId, shareId);
    if (!removed) throw createError(404, 'Share not found');
  };

  /** Who currently has this file, for its owner. */
  const listDocumentShares = async (
    actor: ShareActor,
    documentId: string,
  ): Promise<DocumentShareList> => {
    await requireDocumentOwner(actor, documentId);
    return {
      shares: (await repo.listSharesForDocument(actor.orgId, documentId)).map(toShare),
    };
  };

  return {
    recordUpload,
    removeByKeys,
    listDocuments,
    getDocument,
    getDocumentContent,
    shareDocument,
    shareFromChat,
    revokeShare,
    listDocumentShares,
  };
};

export type DocumentsService = ReturnType<typeof createDocumentsService>;
