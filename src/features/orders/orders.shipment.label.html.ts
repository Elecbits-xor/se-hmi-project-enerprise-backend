import { barcodeSvg } from '../../shared/pdf/barcode.js';
import { PDF_SANS, pdfFontFaces } from '../../shared/pdf/fonts.js';
import { escapeHtml } from '../../shared/html.js';
import type {
  ShippingLabelFields,
  ShippingLabelLayout,
} from './orders.shipment.label.js';

/**
 * The shipping label as a printable page: one sticker-sized page per box, every page the size of
 * the stock it is printed on. What a label says is `orders.shipment.label.ts`.
 *
 * TWO arrangements, portrait and landscape, and they draw THE SAME FACTS — `fields.facts` is
 * built once and this module only decides where the zones sit. Nothing here formats a value.
 *
 * The code is vector SVG from `bwip-js`: a Code 128 of the shipment number, and a second one of
 * the AWB when a booking exists. On a 203dpi label printer a raster code is where scanning fails
 * first, which is what this avoids.
 */

/*
 * The stock this design was drawn against, in inches. Every internal measure is an `em` of a root
 * that scales with the real stock's width, so one drawing serves 4x6 and 6x8 alike WITHOUT any
 * scaling at render time.
 *
 * It used to be scaled by a script that set `zoom` on the sticker once the fonts had loaded.
 * That broke the PDF in two ways at once. `zoom` scales an element's LAYOUT box, so the sticker
 * took part in print fragmentation at its scaled size and a sliver of it paginated onto the next
 * sheet; and `document.fonts.ready.then()` races the renderer, which waits on the same promise,
 * so some renders printed before the callback had scaled anything at all. The on-screen preview
 * never ran the script, which is why only the download looked wrong.
 */
const PORTRAIT_DESIGN_PX = 460;
const LANDSCAPE_DESIGN_PX = 690;
/** CSS pixels per inch. Fixed by the spec, not by the printer's dpi. */
const CSS_PPI = 96;

/*
 * A quiet edge between the sticker's rule and the cut edge of the stock. Small on purpose: a
 * label should still fill its backing, and a thermal printer's own feed tolerance eats a little
 * more than this.
 */
const PAGE_PADDING_IN = 0.08;
// Tall enough that each bar clears the two printed dots a 203dpi printer needs to resolve one.
const CODE_HEIGHT_PX = 54;
const AWB_CODE_HEIGHT_PX = 34;

const factRows = (fields: ShippingLabelFields): string =>
  fields.facts
    .map(
      (fact) =>
        `<tr><td class="fact-label">${escapeHtml(fact.label)}</td>` +
        `<td class="fact-value">${escapeHtml(fact.value)}</td></tr>`,
    )
    .join('');

const addressBlock = (
  heading: string,
  block: ShippingLabelFields['shipTo'],
  extraClass: string,
): string => `<div class="zone ${extraClass}">
  <div class="zone-heading">${escapeHtml(heading)}</div>
  ${block.name ? `<div class="addressee">${escapeHtml(block.name)}</div>` : ''}
  ${block.lines.map((line) => `<div class="address-line">${escapeHtml(line)}</div>`).join('')}
</div>`;

/** The destination country, promoted to its own line on an export only (docs/46 decision 6). */
const countryBanner = (fields: ShippingLabelFields): string =>
  fields.destinationCountry
    ? `<div class="country">${escapeHtml(fields.destinationCountry)}</div>`
    : '';

const shipmentCode = (fields: ShippingLabelFields): string => `<div class="code-zone">
  <div class="code">${barcodeSvg('code128', fields.barcodePayload, {
    width: '100%',
    height: `${CODE_HEIGHT_PX}px`,
  })}</div>
  <div class="code-text">${escapeHtml(fields.shipmentNumber)}</div>
</div>`;

/*
 * The AWB has its own zone rather than a slot beside the shipment number, and the zone COLLAPSES
 * when there is no booking. An absent value inside a shared zone leaves a gap that reads as a
 * printing fault; an absent zone reads as nothing at all, which is the truth — most labels go on
 * the carton before the carrier is booked.
 */
const awbZone = (fields: ShippingLabelFields): string =>
  fields.awb
    ? `<div class="zone awb">
         <div class="zone-heading">AWB</div>
         <div class="code">${barcodeSvg('code128', fields.awb, {
           width: '100%',
           height: `${AWB_CODE_HEIGHT_PX}px`,
         })}</div>
         <div class="code-text">${escapeHtml(fields.awb)}</div>
       </div>`
    : '';

const header = (fields: ShippingLabelFields): string => `<div class="zone header">
  <div class="box-of">${escapeHtml(fields.boxOfLine)}</div>
  <div class="shipment-number">${escapeHtml(fields.shipmentNumber)}</div>
</div>`;

const factsZone = (fields: ShippingLabelFields): string =>
  `<div class="zone facts"><table>${factRows(fields)}</table></div>`;

/** 4x6 and up, portrait: one column, zones stacked in reading order. */
const portrait = (fields: ShippingLabelFields): string => `<div class="sticker portrait">
  ${header(fields)}
  ${countryBanner(fields)}
  ${addressBlock('SHIP TO', fields.shipTo, 'ship-to')}
  ${addressBlock('FROM', fields.shipFrom, 'ship-from')}
  <div class="zone">${shipmentCode(fields)}</div>
  ${awbZone(fields)}
  ${factsZone(fields)}
</div>`;

/** 6x4 and up, landscape: the same zones in two columns. Same facts, same order. */
const landscape = (
  fields: ShippingLabelFields,
): string => `<div class="sticker landscape">
  ${header(fields)}
  ${countryBanner(fields)}
  <div class="columns">
    <div class="column left">
      ${addressBlock('SHIP TO', fields.shipTo, 'ship-to')}
      ${addressBlock('FROM', fields.shipFrom, 'ship-from')}
    </div>
    <div class="column right">
      <div class="zone">${shipmentCode(fields)}</div>
      ${awbZone(fields)}
      ${factsZone(fields)}
    </div>
  </div>
</div>`;

/*
 * Pixels on purpose, as on the GRN label and unlike the A4 reports: the sticker is drawn at a
 * fixed design width and scaled to the stock as a whole, so its internal measures only have to be
 * right relative to each other.
 */
/*
 * The root em for a given stock, as a multiple of the browser's 16px default.
 *
 * Derived from the design width so the type keeps the density it was drawn at: the old script
 * scaled a 460px drawing down to the stock, and this reproduces that ratio in the cascade
 * instead. Measured against the PADDED width, because that is the room the sticker actually has.
 */
const rootEm = (widthIn: number, layout: ShippingLabelLayout): string => {
  const designPx = layout === 'landscape' ? LANDSCAPE_DESIGN_PX : PORTRAIT_DESIGN_PX;
  const contentPx = (widthIn - 2 * PAGE_PADDING_IN) * CSS_PPI;
  return (contentPx / designPx).toFixed(4);
};

const styles = (
  widthIn: number,
  heightIn: number,
  layout: ShippingLabelLayout,
): string => `
  ${pdfFontFaces({ sans: true })}
  @page { size: ${widthIn}in ${heightIn}in; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: #fff; }
  body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  /*
   * ONE page element per box, exactly the size of the stock, and nothing inside it may grow the
   * box. Clipping plus break-inside: avoid is what keeps a long address from
   * fragmenting a sticker across two sheets: it is clipped, which is visible and wrong in an
   * obvious way, rather than paginated, which looks like a printer fault.
   *
   * The root font size is what carries the design from one stock to another. Every measure below
   * is an em of it, so a 6in-wide label is the 4in one at 1.5x, drawn by the layout engine rather
   * than scaled after the fact.
   */
  .page {
    width: ${widthIn}in; height: ${heightIn}in; overflow: hidden;
    padding: ${PAGE_PADDING_IN}in;
    font-size: ${rootEm(widthIn, layout)}rem;
    page-break-after: always; break-after: page;
    page-break-inside: avoid; break-inside: avoid;
  }
  .page:last-child { page-break-after: auto; break-after: auto; }
  /*
   * The sticker IS the page. It fills the stock exactly, and the spare room collects in the LAST
   * zone rather than leaving a blank band down one side.
   */
  .sticker {
    width: 100%; height: 100%; overflow: hidden;
    display: flex; flex-direction: column;
    color: #000; background: #fff; font-family: ${PDF_SANS};
    border: 2px solid #000;
  }
  .zone { border-bottom: 1px solid #000; padding: .5em .625em; }
  .sticker > .zone:last-child, .column > .zone:last-child { border-bottom: none; }
  .header {
    display: flex; align-items: baseline; justify-content: space-between; gap: .625em;
    border-bottom-width: 2px;
  }
  .box-of { font-size: 1.375em; font-weight: 800; letter-spacing: .03em; }
  .shipment-number { font-size: .8125em; font-weight: 700; letter-spacing: .02em;
                     white-space: nowrap; }
  .country {
    padding: .375em .625em; border-bottom: 2px solid #000; text-align: center;
    font-size: 1.25em; font-weight: 800; letter-spacing: .1em;
  }
  .zone-heading { font-size: .625em; font-weight: 700; letter-spacing: .12em;
                  margin-bottom: .4em; }
  .ship-to { flex: 0 0 auto; }
  .ship-to .addressee { font-size: 1.25em; font-weight: 800; line-height: 1.15; }
  .ship-to .address-line { font-size: .875em; line-height: 1.35; overflow-wrap: anywhere; }
  .ship-from .addressee { font-size: .75em; font-weight: 700; }
  .ship-from .address-line { font-size: .6875em; line-height: 1.3; overflow-wrap: anywhere; }
  .code-zone { text-align: center; }
  /* The SVG carries its own width/height attributes; these override them so the code scales with
     the stock like everything else. Vector, so there is nothing to resample. */
  .code { display: block; }
  .code svg { display: block; width: 100%; height: 3.375em; }
  .awb .code svg { height: 2.125em; }
  .code-text { margin-top: .19em; font-size: .75em; font-weight: 700; letter-spacing: .08em; }
  .awb .code-text { font-size: .6875em; }
  /*
   * The LAST zone absorbs the spare room, so the slack collects at the bottom of the sticker
   * rather than in the middle of it. The table stays top-aligned inside the zone, so the facts
   * sit directly under the code and the empty space is below them.
   *
   * The cost, accepted: the code no longer sits at a fixed height up from the bottom edge, so it
   * moves with the length of the address. Fine for a hand scanner, not for a fixed-position one.
   */
  .facts { flex: 1 1 auto; min-height: 0; }
  .facts table { width: 100%; border-collapse: collapse; }
  .facts td { padding: .06em 0; vertical-align: top; font-size: .6875em; }
  .fact-label { width: 34%; font-weight: 700; letter-spacing: .02em; }
  .fact-value { font-weight: 600; overflow-wrap: anywhere; }
  .columns { display: flex; flex: 1 1 auto; min-height: 0; }
  .column { display: flex; flex-direction: column; flex: 1 1 0; min-width: 0; overflow: hidden; }
  .column.left { border-right: 2px solid #000; }
`;

/**
 * Every box of one consignment in ONE document, a sticker-sized page each, in box order.
 *
 * One PDF of N pages rather than N files: a warehouse prints the set in one go, and one key per
 * consignment keeps `ensureFiledPdf`'s reuse working — N files would each need their own row and
 * their own staleness check for no gain.
 */
export const renderShippingLabelsHtml = (input: {
  labels: ShippingLabelFields[];
  layout: ShippingLabelLayout;
  widthIn: number;
  heightIn: number;
  documentTitle: string;
}): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(input.documentTitle)}</title>
<style>${styles(input.widthIn, input.heightIn, input.layout)}</style>
</head>
<body>
${input.labels
  .map(
    (fields) =>
      `<div class="page">${input.layout === 'landscape' ? landscape(fields) : portrait(fields)}</div>`,
  )
  .join('\n')}
</body>
</html>`;
