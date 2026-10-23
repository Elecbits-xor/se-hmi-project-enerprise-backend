import sanitizeHtml from 'sanitize-html';

/**
 * The one place terms content is cleaned.
 *
 * `org_terms` create and update are the only paths in the system that accept this HTML — the PO
 * and PI issue endpoints take a terms **id**, never text — so sanitising here covers every write.
 * That is deliberate: sanitising at render instead would put the burden on every renderer, and the
 * browser and the PDF are two of them, so one forgotten call would be a hole.
 *
 * The allowlist is the formatting a clause list actually needs. Everything else is dropped rather
 * than escaped: a `<script>` rendered as visible text in a legal document is not better than one
 * removed, it is just confusing.
 */

/**
 * Links are NOT allowed, and that is a decision rather than an oversight (note 59, D-A).
 *
 * A terms page that can link out can be used to phish the counterparty, and in a PDF the
 * destination is invisible to whoever is signing. Terms that need to reference something should
 * name it in words. `a` is absent from the tag list below, so a link's text survives and its
 * target does not.
 */
const ALLOWED_TAGS = [
  'p',
  'br',
  'b',
  'i',
  'u',
  'strong',
  'em',
  'ul',
  'ol',
  'li',
  'h1',
  'h2',
  'h3',
  // The editor's Quote: a clause set apart, e.g. a statutory extract quoted verbatim.
  'blockquote',
  'table',
  'thead',
  'tbody',
  'tr',
  'td',
  'th',
] as const;

/**
 * Clean a terms body.
 *
 * No attributes survive at all — `allowedAttributes: {}`. That is what removes `onclick`, `style`
 * and every other event or inline-style vector in one rule, instead of a list of forbidden names
 * that has to be kept ahead of the next one. A clause list needs no attributes.
 */
export const sanitizeTermsContent = (html: string): string =>
  sanitizeHtml(html, {
    allowedTags: [...ALLOWED_TAGS],
    allowedAttributes: {},
    // Drop the contents of these outright rather than keeping the text inside them.
    nonTextTags: ['style', 'script', 'textarea', 'option', 'noscript'],
    disallowedTagsMode: 'discard',
  }).trim();

/**
 * Whether what is left after sanitising is actually a document.
 *
 * `<script>alert(1)</script>` sanitises to an empty string, and `<p></p>` to markup with no words
 * in it. Both are "valid HTML" and neither is a set of terms, so the service refuses them with a
 * 422 rather than storing a page that prints blank.
 */
export const isBlankHtml = (html: string): boolean =>
  sanitizeHtml(html, { allowedTags: [], allowedAttributes: {} })
    .replace(/&nbsp;/g, ' ')
    .trim().length === 0;
