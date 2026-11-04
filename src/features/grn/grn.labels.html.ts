import { barcodeSvg } from '../../shared/pdf/barcode.js';
import { PDF_SANS, pdfFontFaces } from '../../shared/pdf/fonts.js';
import { escapeHtml } from '../../shared/html.js';
import {
  GRN_LABEL_ROWS,
  type GrnLabelFields,
  type GrnLabelLayout,
} from './grn.labels.js';

/**
 * The goods-receiving sticker as a printable page: one label per PDF page, each page the size of
 * the sticker it is printed on. What a label says is `grn.labels.ts`.
 *
 * A port of the frontend's `GrnReceivingLabel` — same table, same type sizes, same two codes — so
 * the server-rendered sticker matches the on-screen preview. The label is drawn at its natural
 * width (760px, as on screen) and then scaled to fill its page, rather than redrawn in sticker
 * units, so one design serves every sticker size.
 *
 * The codes are vector SVG from `bwip-js`: a Code 128 of the GRN number in the header, and a
 * PDF417 of the GS1 tracking string at the foot. On a 203dpi label printer a raster code is where
 * scanning fails first, which is what this replaces.
 */

const LABEL_WIDTH_PX = 760;
// Each PDF417 row must clear the two printed dots a 203dpi printer needs to resolve one.
const TRACKING_CODE_HEIGHT_PX = 58;

const cell = (
  label: string,
  value: string,
  isStacked: boolean,
  isLast: boolean,
): string => {
  const edge = isLast ? ' last' : '';
  return isStacked
    ? `<td class="value${edge}"><div class="stacked-label">${escapeHtml(label)}</div><div>${escapeHtml(value)}</div></td>`
    : `<td class="label">${escapeHtml(label)}</td><td class="value${edge}">${escapeHtml(value)}</td>`;
};

const renderLabel = (fields: GrnLabelFields, layout: GrnLabelLayout): string => {
  // How many table columns the body produces: a stacked field is one cell, side by side two. The
  // header spans exactly this many, or a white gap is left down the right.
  const columnCount = layout.pairsPerRow * (layout.isStacked ? 1 : 2);
  const titleSpan = Math.max(1, columnCount - Math.max(1, Math.round(columnCount / 3)));
  const grnSpan = Math.max(1, columnCount - titleSpan);

  const rows: { label: string; value: string }[][] = [];
  for (let at = 0; at < GRN_LABEL_ROWS.length; at += layout.pairsPerRow) {
    rows.push(
      GRN_LABEL_ROWS.slice(at, at + layout.pairsPerRow).map((row) => ({
        label: row.label,
        value: String(fields[row.key] ?? ''),
      })),
    );
  }

  const body = rows
    .map((row, index) => {
      const cells = row.map((item, position) =>
        cell(item.label, item.value, layout.isStacked, position === row.length - 1),
      );
      // The last row is padded so its cells keep the column widths the rows above set.
      if (index === rows.length - 1) {
        const missing = layout.pairsPerRow - row.length;
        for (let pad = 0; pad < missing; pad += 1) {
          cells.push(cell('', '', layout.isStacked, pad === missing - 1));
        }
      }
      return `<tr>${cells.join('')}</tr>`;
    })
    .join('');

  return `<div class="sticker">
  <table>
    <tr>
      <td class="label title" colspan="${titleSpan}"
          style="width:${(titleSpan / columnCount) * 100}%">GOODS RECEIVING LABEL</td>
      <td class="value grn last" colspan="${grnSpan}"
          style="width:${(grnSpan / columnCount) * 100}%">
        <div class="grn-number">${escapeHtml(fields.grnNumber)}</div>
        <div class="grn-code">${barcodeSvg('code128', fields.compactGrnNumber, {
          width: '100%',
          height: '28px',
        })}</div>
      </td>
    </tr>
    ${body}
    <tr>
      <td class="value tracking last" colspan="${columnCount}">
        <div class="tracking-caption">TRACKING BARCODE (Scan for details)</div>
        <div class="tracking-code">${barcodeSvg('pdf417', fields.trackingPayload, {
          width: 'auto',
          height: `${TRACKING_CODE_HEIGHT_PX}px`,
        })}</div>
        <div class="tracking-text">${escapeHtml(fields.trackingPayload)}</div>
      </td>
    </tr>
  </table>
</div>`;
};

/**
 * Pixels on purpose here, unlike the A4 reports: the label is designed at screen size and scaled
 * to the sticker as a whole, so its internal measures only need to be right relative to each other.
 */
const styles = (widthIn: number, heightIn: number): string => `
  ${pdfFontFaces({ sans: true })}
  @page { size: ${widthIn}in ${heightIn}in; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: #fff; }
  body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .page {
    width: ${widthIn}in; height: ${heightIn}in; overflow: hidden;
    display: flex; align-items: center; justify-content: center;
    page-break-after: always;
  }
  .page:last-child { page-break-after: auto; }
  /* flex: none, or the page (a flex box the sticker's width) shrinks the 760px label to fit it
     before it is measured: the text wraps more, the label measures taller than it is, and the
     scale-to-fit comes out small enough to leave a fifth of the sticker blank. */
  .sticker { flex: none; width: ${LABEL_WIDTH_PX}px; color: #111; background: #fff;
             font-family: ${PDF_SANS}; }
  /* Full height, so rows share whatever room the sticker has once it is fitted (FIT_SCRIPT). */
  table { width: 100%; height: 100%; border-collapse: collapse; table-layout: fixed; }
  td { margin: 0; color: #111; background: #fff; border-right: 1px solid #111;
       border-bottom: 1px solid #111; overflow-wrap: anywhere; }
  td.last { border-right: none; }
  td.label { padding: 6px 8px; font-size: 10px; font-weight: 600; vertical-align: top; }
  td.value { padding: 6px 8px; font-size: 12px; font-weight: 700; vertical-align: middle; }
  .stacked-label { font-size: 9px; font-weight: 600; margin-bottom: 2px; }
  td.title { padding: 14px 12px; font-size: 22px; font-weight: 800; letter-spacing: .6px;
             text-align: center; vertical-align: middle; }
  td.grn { padding: 8px 10px 6px; text-align: center; }
  .grn-number { font-size: 16px; font-weight: 800; letter-spacing: .3px; white-space: nowrap; }
  .grn-code { margin-top: 4px; }
  td.tracking { padding: 8px 10px 10px; text-align: center; }
  .tracking-caption { font-size: 9px; font-weight: 700; letter-spacing: .4px; margin-bottom: 6px; }
  .tracking-code { display: flex; justify-content: center; }
  .tracking-text { margin-top: 6px; font-size: 9px; font-weight: 700; letter-spacing: .2px;
                   word-break: break-all; }
`;

/*
 * Scale each sticker to its page, then stretch it to the page's exact proportions. Done in the page
 * because the label's drawn height depends on how its text wraps, which only the layout engine
 * knows — and only once the embedded font has loaded, so it waits for `document.fonts.ready`
 * (which the renderer also waits for before printing).
 *
 * Scaling alone leaves a band of white: the arrangement picked for a sticker is only an estimate of
 * its shape, so the label meets the page on one side and falls short on the other. Giving it the
 * page's proportions in its own units lets the table share the spare room between its rows (or
 * widen its columns), so every sticker is filled edge to edge. Our own script over our own
 * template; nothing a user typed reaches it as code.
 */
const FIT_SCRIPT = `
  document.fonts.ready.then(function () {
    document.querySelectorAll('.page').forEach(function (page) {
      var sticker = page.firstElementChild;
      var scale = Math.min(page.clientWidth / sticker.offsetWidth,
                           page.clientHeight / sticker.offsetHeight);
      sticker.style.zoom = String(scale);
      sticker.style.width = page.clientWidth / scale + 'px';
      sticker.style.height = page.clientHeight / scale + 'px';
    });
  });
`;

/** Every label in one document, one sticker-sized page each, in the order given. */
export const renderGrnLabelsHtml = (input: {
  labels: GrnLabelFields[];
  layout: GrnLabelLayout;
  widthIn: number;
  heightIn: number;
  documentTitle: string;
}): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(input.documentTitle)}</title>
<style>${styles(input.widthIn, input.heightIn)}</style>
</head>
<body>
${input.labels.map((fields) => `<div class="page">${renderLabel(fields, input.layout)}</div>`).join('\n')}
<script>${FIT_SCRIPT}</script>
</body>
</html>`;
