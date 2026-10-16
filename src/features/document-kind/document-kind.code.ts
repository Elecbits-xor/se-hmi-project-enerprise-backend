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
