import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

/**
 * The fonts every server-rendered document is set in, embedded in the HTML as `@font-face`.
 *
 * WHY NOT THE SYSTEM FONTS. Chrome's PDF writer embeds a system font (Arial, Courier New) once
 * PER FONT SIZE on the page — about 17 KB each — so a label with five type sizes carried five
 * copies of Arial Bold and was mostly font. A font loaded through `@font-face` is embedded once
 * for the whole document, whatever the sizes: the same label fell from 86 KB to about 20 KB.
 *
 * It also makes the PDF the same everywhere. A system font is whatever the host has: Arial on a
 * Mac, a substitute in the Debian image, so a document could measure differently in production
 * than on a developer's machine.
 *
 * WHICH FONTS. Google's open (OFL) versions of the Liberation fonts, metrically identical to the
 * ones the templates were designed with, so no layout moves:
 *   Arimo    = Arial        (the GRN label, the delivery challan)
 *   Cousine  = Courier New  (the NCR and CAPA reports, the PO and PI)
 * Latin only, regular and bold. A character outside Latin (₹, say) falls back to a system font
 * for that glyph; only then does a second font enter the PDF.
 */

const require = createRequire(import.meta.url);

/** A font file from its package, as a base64 data URL. Read once, when this module loads. */
const fontDataUrl = (specifier: string): string =>
  `data:font/woff2;base64,${readFileSync(require.resolve(specifier)).toString('base64')}`;

const ARIMO = {
  regular: fontDataUrl('@fontsource/arimo/files/arimo-latin-400-normal.woff2'),
  bold: fontDataUrl('@fontsource/arimo/files/arimo-latin-700-normal.woff2'),
};
const COUSINE = {
  regular: fontDataUrl('@fontsource/cousine/files/cousine-latin-400-normal.woff2'),
  bold: fontDataUrl('@fontsource/cousine/files/cousine-latin-700-normal.woff2'),
};

/** The family names the templates use. Followed by the system font they replace, as a fallback. */
export const PDF_SANS = `'PdfSans', Arial, Helvetica, sans-serif`;
export const PDF_MONO = `'PdfMono', 'Courier New', monospace`;

const face = (family: string, weight: number, url: string): string =>
  `@font-face { font-family: '${family}'; font-style: normal; font-weight: ${weight}; ` +
  `font-display: block; src: url(${url}) format('woff2'); }`;

/**
 * The `@font-face` rules for the families a document uses, to go at the top of its stylesheet.
 * Weights 600 and 800 resolve to the bold face, so a template's weights need not change.
 */
export const pdfFontFaces = (families: { sans?: boolean; mono?: boolean }): string =>
  [
    ...(families.sans
      ? [face('PdfSans', 400, ARIMO.regular), face('PdfSans', 700, ARIMO.bold)]
      : []),
    ...(families.mono
      ? [face('PdfMono', 400, COUSINE.regular), face('PdfMono', 700, COUSINE.bold)]
      : []),
  ].join('\n');
