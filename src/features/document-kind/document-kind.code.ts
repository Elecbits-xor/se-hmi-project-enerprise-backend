import { DOCUMENT_KIND_CODE_MAX_LENGTH } from '../../shared/constants/constants.js';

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
  // No seeded kind is a carton sticker, so the receiving labels are filed as Other rather than
  // under a kind that would mislabel them.
  grnLabels: 'other',
} as const;
