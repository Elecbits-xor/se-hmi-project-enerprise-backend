import {
  DEFAULT_DOCUMENT_KIND,
  DOCUMENT_KIND_CODE_MAX_LENGTH,
  type ShipmentDocumentKind,
} from '../../shared/constants/constants.js';

/**
 * Turning a kind's name into its code. Pure, so the create path, the seed and a test all derive
 * the value the same way without reaching for a database.
 */

/**
 * The code a kind created under this name gets: 'Test report' -> `test_report`,
 * 'Licence & registration' -> `licence_registration`. snake_case rather than the MSL list's
 * kebab-case, because it is the value `documents.kind` already held for the typed uploads
 * (`bom`, `gerber`, `pnp`) and what `?kind=` filters on.
 */
export const documentKindCodeOf = (name: string): string =>
  name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, DOCUMENT_KIND_CODE_MAX_LENGTH)
    .replace(/_+$/, '');

/**
 * What a code in a URL or an upload means. Codes are stored canonically, so `Banking` or one
 * pasted with a stray space is asking about `banking` rather than about nothing.
 */
export const normalizeDocumentKindCode = (code: string): string =>
  code.trim().toLowerCase();

/**
 * The seeded kind every server-generated PDF is filed under, one entry per document, so the
 * whole list of what the server generates and how it is labelled reads in one place.
 *
 * Codes, not rows: the row (its id and current name) is looked up in `global_document_kinds`
 * on each generate, so a kind the platform renames needs no change here. Which kind a document
 * IS stays in code because it changes only when the document does. A code the platform has not
 * seeded files the PDF with no kind rather than refusing to generate it.
 */
export const GENERATED_DOCUMENT_KIND_CODES = {
  // "Purchase orders, invoices, delivery challans and quotations": exactly what the seed wrote
  // `commercial` for, so the PO, PI and challan take it rather than carving kinds of their own
  // out of a list the platform keeps coarse.
  purchaseOrder: 'commercial',
  proformaInvoice: 'commercial',
  deliveryChallan: 'commercial',
  // "Inspection, test and sample reports".
  ncrReport: 'test_report',
  capaReport: 'test_report',
  // "Carton, shipping and identification labels": one kind for both label generators, because
  // they are the same genus — a sticker that identifies physical goods — and one kind means one
  // filter returns every label in the system. Until migration 0202 seeded it, both were filed as
  // Other, which is exactly what made a label unfilterable.
  grnLabels: 'label',
  shippingLabel: 'label',
} as const;

/**
 * What global kind a consignment's paper is, derived from the ROLE it plays for that consignment.
 *
 * Two taxonomies answer two different questions (docs/46 decision 8): `shipment_document_kind`
 * is the role the paper plays for a consignment, `global_document_kinds` is what KIND of file it
 * is. A challan is `delivery_challan` in the first and `commercial` in the second, and the global
 * list stays coarse on purpose — three of the four roles here collapse onto one kind.
 *
 * The mirror of `GENERATED_DOCUMENT_KIND_CODES` for files we did NOT produce. The attach path
 * takes an already-uploaded `documentId` and used to record only the role, so nothing ever said
 * a tax invoice was `commercial`: the uploader picked a kind in a general file dialog and the
 * default was Other. Twelve of fourteen live rows are filed wrongly because of it.
 *
 * FILL A GAP, NEVER OVERWRITE A DECISION — see `shipmentDocumentKindFix`.
 */
export const SHIPMENT_DOCUMENT_GLOBAL_KIND_CODES: Record<ShipmentDocumentKind, string> = {
  delivery_challan: 'commercial',
  e_way_bill: 'commercial',
  tax_invoice: 'commercial',
  shipping_label: 'label',
};

/**
 * The kind to re-file an attached document under, or null to leave it alone.
 *
 * Only an ABSENT or `other` kind is filled. A kind the uploader chose deliberately stands:
 * `kind_snapshot` is a snapshot precisely so a file keeps what it was filed under, and silently
 * re-filing a deliberate choice is the behaviour that snapshot exists to prevent. Other is not a
 * choice — it is the file dialog's default, and the reason a label would be unfilterable.
 */
export const shipmentDocumentKindFix = (
  role: ShipmentDocumentKind,
  currentCode: string | null | undefined,
): string | null => {
  if (currentCode && currentCode !== DEFAULT_DOCUMENT_KIND) return null;
  const wanted = SHIPMENT_DOCUMENT_GLOBAL_KIND_CODES[role];
  return wanted === currentCode ? null : wanted;
};
