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
 * The seeded kinds a server-generated PDF is filed under, by what it is. In one place so every
 * generated document answers "what kind is this?" from the same list the platform seeds
 * (migration 0174), and a kind the platform renames is changed here once.
 */
export const GENERATED_DOCUMENT_KIND_CODES = {
  // "Inspection, test and sample reports": the NCR and CAPA reports. IQC lot photos too.
  qualityReport: 'test_report',
  // "Purchase orders, invoices, delivery challans and quotations".
  deliveryChallan: 'commercial',
  // No seeded kind is a carton sticker, so the receiving labels are filed as Other rather than
  // under a kind that would mislabel them.
  receivingLabel: 'other',
} as const;
