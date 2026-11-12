import { PDF_SANS, pdfFontFaces } from '../../shared/pdf/fonts.js';
import { escapeHtml } from '../../shared/html.js';
import { formatReportDate } from '../../shared/pdf/report-html.js';
import type { DeliveryChallanModel } from './orders.challan.js';

/**
 * The delivery challan as a printable A4 page. What it says is `orders.challan.ts`.
 *
 * A port of the frontend's `DeliveryChallanDocument`, drawn by the server rather than
 * screenshotted in a browser: real text, the same on every machine, and no second step that can
 * leave a numbered challan without its file because a tab was closed.
 *
 * NO VALUE COLUMNS, and that is the point rather than an omission. A challan moves goods nobody
 * has bought — a sample, a job-work issue, a stock transfer — so it carries Sr. No., description,
 * HSN and quantity, and stops. A rate here would make a free sample look like a sale; the tax
 * invoice is the document that carries money.
 *
 * Every value is escaped.
 */

const RULE = '0.75pt solid #1e293b';

const STYLES = `
  ${pdfFontFaces({ sans: true })}
  @page { size: A4; margin: 14mm 12mm; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  /* 1px clear of the right margin: see report-html.ts. A full-width rule otherwise loses most of
     its right end to the page clip. */
  body {
    font-family: ${PDF_SANS};
    padding-right: 1px;
    color: #0f172a;
    font-size: 9pt;
    line-height: 1.35;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  p { margin: 0; }
  .top, .parties { display: flex; align-items: flex-start; justify-content: space-between;
                   gap: 24pt; }
  .issuer { min-width: 0; }
  .issuer-name { font-size: 11.5pt; font-weight: 700; }
  .doc { flex: none; text-align: right; }
  .doc-title { font-size: 17pt; font-weight: 700; letter-spacing: -0.2pt; }
  .doc-number { font-weight: 700; margin-top: 1pt; }
  .parties { margin-top: 18pt; }
  .label { font-style: italic; color: #475569; }
  .deliver-name { font-weight: 700; }
  table.facts { flex: none; border-collapse: collapse; }
  table.facts td { padding: 0 0 1pt; }
  table.facts td.key { padding-right: 18pt; color: #475569; }
  table.facts td.val { text-align: right; }
  .supply { margin-top: 12pt; }
  table.lines { width: 100%; margin-top: 12pt; border-collapse: collapse; table-layout: fixed; }
  table.lines th { background: #1e293b; color: #fff; font-weight: 600; text-align: left;
                   padding: 5pt 6pt; }
  table.lines td { padding: 5pt 6pt; vertical-align: top; border-bottom: ${RULE};
                   overflow-wrap: anywhere; }
  table.lines .num { width: 48pt; white-space: nowrap; }
  table.lines .hsn { width: 80pt; }
  table.lines .qty { width: 55pt; text-align: right; }
  tr { page-break-inside: avoid; }
  .mpn { color: #475569; }
  .total { margin-top: 6pt; font-weight: 600; }
  .notes { margin-top: 22pt; page-break-inside: avoid; }
  .notes-title { font-weight: 600; }
  .notes-body { white-space: pre-wrap; }
  /* A ruled line to sign and stamp by hand. No stored signature image: nothing in the system holds
     one, and a printed one nobody applied is worse than a blank line. */
  .sign { margin-top: 40pt; display: flex; align-items: flex-end; gap: 8pt;
          page-break-inside: avoid; }
  .sign-line { flex: 1; border-bottom: ${RULE}; }
`;

const lineRows = (model: DeliveryChallanModel): string =>
  model.lines
    .map(
      (line, index) => `<tr>
        <td class="num">${index + 1}</td>
        <td>${escapeHtml(line.name)}${line.mpn ? `<div class="mpn">${escapeHtml(line.mpn)}</div>` : ''}</td>
        <td class="hsn"></td>
        <td class="qty">${line.quantity}</td>
      </tr>`,
    )
    .join('');

const paragraphs = (lines: string[]): string =>
  lines.map((line) => `<p>${escapeHtml(line)}</p>`).join('');

export const renderDeliveryChallanHtml = (
  model: DeliveryChallanModel,
): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(`Delivery Challan ${model.challanNumber}`)}</title>
<style>${STYLES}</style>
</head>
<body>
<section class="top">
  <div class="issuer">
    <p class="issuer-name">${escapeHtml(model.issuerName)}</p>
    ${paragraphs(model.issuerAddressLines)}
    ${model.issuerTaxLine ? `<p>${escapeHtml(model.issuerTaxLine)}</p>` : ''}
  </div>
  <div class="doc">
    <p class="doc-title">Delivery Challan</p>
    <p class="doc-number">Delivery Challan# ${escapeHtml(model.challanNumber)}</p>
  </div>
</section>

<section class="parties">
  <div>
    <p class="label">Deliver To</p>
    <p class="deliver-name">${escapeHtml(model.deliverToName ?? '-')}</p>
    ${paragraphs(model.deliverToLines)}
  </div>
  <table class="facts">
    <tr><td class="key">Challan Date :</td><td class="val">${escapeHtml(formatReportDate(model.challanDate))}</td></tr>
    <tr><td class="key">Challan Type :</td><td class="val">${escapeHtml(model.purpose)}</td></tr>
    <tr><td class="key">Consignment :</td><td class="val">${escapeHtml(model.shipmentNumber)}</td></tr>
  </table>
</section>

${model.placeOfSupply ? `<p class="supply">Place Of Supply: ${escapeHtml(model.placeOfSupply)}</p>` : ''}

<table class="lines">
  <thead>
    <tr>
      <th class="num">Sr. No.</th>
      <th>Item &amp; Description</th>
      <!-- Blank until the HSN reaches the order line from the PO/PI (docs/40 §7). A statutory
           field left empty is honest; a guessed one is not. -->
      <th class="hsn">HSN/SAC</th>
      <th class="qty">Qty</th>
    </tr>
  </thead>
  <tbody>${lineRows(model)}</tbody>
</table>
<p class="total">Items in Total ${model.totalQuantity}</p>

${
  model.notes
    ? `<div class="notes"><p class="notes-title">Notes</p><p class="notes-body">${escapeHtml(model.notes)}</p></div>`
    : ''
}

<div class="sign"><span>Authorized Signature</span><span class="sign-line"></span></div>
</body>
</html>`;
