import createError from 'http-errors';
import type { Logger } from 'pino';
import type { PortalType, ProjectType } from '../../shared/constants/constants.js';
import {
  attachmentDisposition,
  objectExists,
  presignGetUrl,
  putObject,
} from '../../shared/s3.js';
import { renderHtmlToPdf } from '../../shared/pdf/render.js';
import { hashDocumentModel } from '../../shared/pdf/document-hash.js';
import type { DocumentKindRepository } from '../document-kind/document-kind.repository.js';
import type { DocumentsRepository } from '../documents/documents.repository.js';
import { buildPoPiDocument, type PoPiDocumentKind } from './po-pi.document.js';
import {
  PO_PI_DOCUMENT_TEMPLATE_VERSION,
  poPiDocumentFilename,
  renderPoPiDocumentHtml,
} from './po-pi.document.html.js';
import { toPoPiAgreement } from './po-pi.dto.js';
import type { AcceptedQuoteResolver } from './po-pi.quote-source.js';
import type { PoPiRepository } from './po-pi.repository.js';
import type { PoPiGeneratedDocument } from './po-pi.schema.js';

/**
 * Generating, storing and serving the PO and PI as PDFs.
 *
 * The flow the whole feature turns on, in one place:
 *
 *   build the document model   (po-pi.document.ts — the same model the paper is drawn from)
 *   hash it
 *     stored hash matches AND the S3 object is still there  ->  presign and return
 *     otherwise                                             ->  render, store, share, record
 *
 * Deriving the staleness signal from the render INPUT is what makes this safe to leave alone:
 * no mutation site anywhere has to remember to invalidate anything, because the hash moves if
 * and only if what the document SAYS moves — or the sheet it is drawn on does, which is what
 * `PO_PI_DOCUMENT_TEMPLATE_VERSION` is bumped for.
 */

/**
 * The `global_document_kinds` code these two label themselves with.
 *
 * `documents.kind` was free text when this was written, and held `purchase_order` /
 * `proforma_invoice` — strings nothing validated. The column is a frozen snapshot of a
 * platform-managed kind now, so the code has to name one the platform actually seeds.
 *
 * `commercial` is that kind, and not a compromise: the seed describes it as "Purchase orders,
 * invoices, delivery challans and quotations", so a generated PO and PI are exactly what it was
 * written for. Adding two kinds of our own would carve out of a list the platform deliberately
 * keeps coarse, and leave that description claiming files that no longer arrive under it.
 *
 * Both map to the same code on purpose. The document still says which it is — the filename, the
 * share note and the agreement it hangs off all do — and `documents` is filtered by kind, not
 * by which half of a handshake produced a file.
 *
 * A code the platform has not seeded resolves to null rather than refusing to generate: the
 * file is still reachable, because a generated document reaches its project through its share
 * rows and not through its kind.
 */
const DOCUMENT_KIND_CODES: Record<PoPiDocumentKind, string> = {
  po: 'commercial',
  pi: 'commercial',
};

/** What the share row says it is, for anyone reading the project's file room. */
const SHARE_NOTE = 'Generated from the agreement';

/**
 * Statuses at which the stored PDF is FROZEN.
 *
 * Regenerating the PDF of a purchase order somebody has already accepted would change the
 * document they agreed to — the one correctness question in this whole feature. Past the
 * handshake the stored file IS the record, and a later edit to the underlying quote (or to this
 * template) must not rewrite history.
 *
 * Before acceptance the paper is still a draft in flight, so the hash rule applies and the
 * download always reflects what the detail endpoint shows.
 *
 * ⚠️ A frozen agreement with NOTHING stored still generates, once. Freezing means "never change
 * what was agreed", not "refuse to produce the document" — an agreement accepted before this
 * feature shipped has no stored file at all, and must still be downloadable.
 */
const FROZEN_STATUSES = new Set([
  'po_accepted',
  'pi_issued',
  'pi_accepted',
  'po_rejected',
  'pi_rejected',
  'cancelled',
]);

/**
 * Who owns each paper and who reads it.
 *
 * The issuer is already recorded on the agreement, so this is READ from the handshake rather
 * than guessed: the buyer raises the PO, the seller issues the PI. Both sides can still download
 * either, because the cross-share grants it and the existing document route enforces
 * owner-or-shared — nothing new is needed for that.
 */
const OWNERSHIP: Record<
  PoPiDocumentKind,
  { owner: 'customer' | 'vendor'; ownerPortal: PortalType; audiencePortal: PortalType }
> = {
  po: { owner: 'customer', ownerPortal: 'customer', audiencePortal: 'vendor' },
  pi: { owner: 'vendor', ownerPortal: 'vendor', audiencePortal: 'customer' },
};

export const createPoPiDocumentService = (deps: {
  repo: PoPiRepository;
  documents: Pick<
    DocumentsRepository,
    'insert' | 'createShares' | 'findByKey' | 'updateGeneratedFile'
  >;
  /** Resolves the kind a generated PDF labels itself with. `findByCode` is the server's own
   *  entry point into the platform list — see its note in the kind repository. */
  documentKinds: Pick<DocumentKindRepository, 'findByCode'>;
  /** Per-kind accepted-offer resolvers — the same registry the detail endpoint reads through. */
  acceptedOffer: Record<ProjectType, AcceptedQuoteResolver | null>;
  log: Logger;
}) => {
  const { repo, documents, documentKinds, acceptedOffer, log } = deps;

  /**
   * Where the object lives. Keyed by AGREEMENT and kind, not by document id, so regenerating
   * overwrites in place rather than leaving the previous PDF orphaned in the bucket on every
   * revision — and so the key still reads as what it is when someone is looking at the bucket.
   */
  const objectKey = (
    ownerOrgId: string,
    agreementId: string,
    kind: PoPiDocumentKind,
  ): string => `po-pi/${ownerOrgId}/${agreementId}/${kind}.pdf`;

  /*
   * Two signatures over the same object: one that saves the file and one that shows it in the
   * page. The disposition is signed into the URL, so neither needs a second copy in the bucket.
   * The preview is the download's header with `inline` for `attachment`, so both name the file
   * the same way and the viewer's own save button offers the real filename.
   */
  const signedUrls = async (key: string, filename: string) => {
    const attachment = attachmentDisposition(filename);
    return {
      downloadUrl: await presignGetUrl(key, undefined, attachment),
      previewUrl: await presignGetUrl(
        key,
        undefined,
        attachment.replace(/^attachment/, 'inline'),
      ),
    };
  };

  /**
   * One agreement's PDF: generated if it has to be, presigned either way.
   *
   * `projectId` + `vendorOrgId` rather than an agreement id, because that is the pair every
   * caller already holds — the customer route knows its project and names a vendor, the vendor
   * route knows the project and is the vendor.
   */
  const ensureDocument = async (ctx: {
    projectId: string;
    vendorOrgId: string;
    kind: PoPiDocumentKind;
    projectType: ProjectType;
    /** Who is asking, for `document_shares.shared_by_membership_id` on a first generate. */
    membershipId: string;
  }): Promise<PoPiGeneratedDocument> => {
    const row = await repo.findRenderableByProjectVendor(ctx.projectId, ctx.vendorOrgId);
    if (!row) throw createError(404, 'Agreement not found');

    // A PI that was never issued is not a document with no file — it is not a document. The PO
    // exists from the moment the agreement does, so it needs no equivalent gate.
    if (ctx.kind === 'pi' && !row.piIssuedAt) {
      throw createError(409, 'The proforma invoice has not been issued yet', {
        code: 'PI_NOT_ISSUED',
      });
    }

    const resolver = acceptedOffer[ctx.projectType];
    const quote = resolver
      ? await resolver.forVendor(row.customerOrgId, ctx.projectId, ctx.vendorOrgId)
      : null;

    const projectName = await repo.findProjectName(ctx.projectId);
    const agreement = toPoPiAgreement(row, quote);
    const model = buildPoPiDocument(agreement, quote, { kind: ctx.kind, projectName });

    // The template version rides along so a change to the sheet itself, not only to what it says,
    // also re-renders stored files.
    // Keys sorted (see `hashDocumentModel`): a refactor that builds the model's fields in a
    // different order must not regenerate every stored PDF on the platform at once.
    const hash = hashDocumentModel({
      model,
      templateVersion: PO_PI_DOCUMENT_TEMPLATE_VERSION,
    });
    const storedId = ctx.kind === 'po' ? row.poDocumentId : row.piDocumentId;

    const { owner, ownerPortal, audiencePortal } = OWNERSHIP[ctx.kind];
    const ownerOrgId = owner === 'customer' ? row.customerOrgId : row.vendorOrgId;
    const audienceOrgId = owner === 'customer' ? row.vendorOrgId : row.customerOrgId;
    const key = objectKey(ownerOrgId, row.id, ctx.kind);

    /*
     * The documents row for this object, and with it the hash of what it was rendered from.
     *
     * Looked up by KEY, not by the id the agreement stores, because the key is what the row is
     * identified BY. If the two ever disagree — the agreement's pointer cleared while the row
     * survived — an id lookup would miss, fall through to the insert, and collide on the unique
     * key with no way out. Asking by key cannot get into that state, and it re-adopts the row
     * instead.
     */
    const existing = await documents.findByKey(ownerOrgId, ownerPortal, key);

    // Reuse when the stored file is both CURRENT and actually present. A frozen agreement skips
    // the hash half of that — what was agreed stands — but still checks the object is there, so
    // a file deleted out from under us regenerates instead of presigning into a 404.
    const frozen = FROZEN_STATUSES.has(row.status);
    const current = frozen
      ? Boolean(storedId)
      : Boolean(storedId) && existing?.contentHash === hash;
    if (current && storedId && (await objectExists(key))) {
      const filename = poPiDocumentFilename(model);
      return {
        documentId: storedId,
        // The download is signed as an attachment so the browser SAVES it. Served as stored, a
        // PDF goes inline and the download button becomes a page change.
        ...(await signedUrls(key, filename)),
        filename,
        regenerated: false,
      };
    }

    const pdf = await renderHtmlToPdf(renderPoPiDocumentHtml(model));
    const location = await putObject({ key, body: pdf, contentType: 'application/pdf' });

    const filename = poPiDocumentFilename(model);

    /*
     * ONE documents row per agreement and kind, updated in place on a re-render.
     *
     * `documents.filekey` is UNIQUE, which is the schema saying one row per object — and the
     * object key here is stable (see `objectKey`), so a second insert for a regenerated PO is a
     * constraint violation rather than a new version. Giving each generation its own key would
     * satisfy the constraint and leave a dead PDF in the bucket for every revision anyone ever
     * made, so the row moves with the bytes instead — and the hash with them.
     */
    if (existing) {
      await documents.updateGeneratedFile(existing.id, {
        filename,
        filesize: pdf.length,
        contentHash: hash,
      });
    }

    /*
     * Resolved per generate rather than cached: the platform can rename a kind, and the point
     * of the snapshot is that the file keeps the name it was filed under at the time.
     */
    const kind = await documentKinds.findByCode(DOCUMENT_KIND_CODES[ctx.kind]);

    const document = existing
      ? { id: existing.id }
      : await documents.insert({
          orgId: ownerOrgId,
          portalType: ownerPortal,
          uploadedByMembershipId: ctx.membershipId,
          kindSnapshot: kind ? { id: kind.id, code: kind.code, name: kind.name } : null,
          filename,
          filetype: 'application/pdf',
          filelocation: location,
          filekey: key,
          filesize: pdf.length,
          contentHash: hash,
        });

    /*
     * TWO share rows, and the self-share is not redundant.
     *
     * `documents` carries no project of its own — a share row is the only thing that puts a file
     * on a project — so without the self-share the issuer's own PO would be missing from the
     * file room of the project that produced it. The cross-share is what lets the counterparty
     * download it through the ordinary owner-or-shared route.
     *
     * Only on a FIRST generate. Re-sharing on every re-render would resurrect a grant the owner
     * had deliberately revoked, and revoking access is theirs to decide, not a side effect of
     * the document being rebuilt.
     */
    if (!existing) {
      await documents.createShares({
        documentIds: [document.id],
        sharedByOrgId: ownerOrgId,
        projectId: ctx.projectId,
        sharedByMembershipId: ctx.membershipId,
        note: SHARE_NOTE,
        audiences: [
          { orgId: ownerOrgId, portalType: ownerPortal },
          { orgId: audienceOrgId, portalType: audiencePortal },
        ],
      });
    }

    await repo.saveGeneratedDocument(row.id, ctx.kind, { documentId: document.id });

    log.info(
      {
        agreementId: row.id,
        projectId: ctx.projectId,
        vendorOrgId: ctx.vendorOrgId,
        kind: ctx.kind,
        documentId: document.id,
        bytes: pdf.length,
        frozen,
      },
      'generated a po/pi document',
    );

    return {
      documentId: document.id,
      ...(await signedUrls(key, filename)),
      filename,
      regenerated: true,
    };
  };

  return { ensureDocument };
};

export type PoPiDocumentService = ReturnType<typeof createPoPiDocumentService>;
