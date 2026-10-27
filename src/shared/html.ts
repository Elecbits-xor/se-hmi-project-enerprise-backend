/**
 * The five characters that can break out of either an element body or an attribute value.
 *
 * For every HTML this server builds from user-typed text: an email body, a PDF template. `'` and
 * `"` are escaped as well as the three structural ones because values land inside attributes
 * too, and a helper that is safe in one context and not the other is a trap for whoever adds the
 * next field.
 */
export const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
