import { escapeHtml } from '../html.js';
import { barcodeSvg } from './barcode.js';
import { PDF_MONO, pdfFontFaces } from './fonts.js';

/**
 * The building blocks every server-rendered QUALITY report is made of (NCR, CAPA): escaping,
 * dates, the masthead, field tables, sections, the footer, the page stylesheet and the HTML
 * shell. Each report composes its own page from these in its feature folder
 * (`ncr.report.html.ts`, `capa.report.html.ts`), the way the PO and PI have
 * `po-pi.document.html.ts` — so a report can change its own page without touching another's,
 * and none of them repeats the stylesheet.
 *
 * The same paper family as the PO and PI — font, rules, A4 with the margin owned by `@page` — so
 * documents an org prints look like one set.
 *
 * Every value is escaped. Nothing here takes markup from a caller, so there is no exception to
 * that rule, unlike the PO's terms.
 */

const DASH = '-';

/**
 * "24 Oct 2026", on India's calendar whatever the server's zone, so a report does not show the
 * previous day for anything raised before 05:30. Null-safe, like every field on these reports.
 */
export const formatReportDate = (iso: string | null | undefined): string => {
  if (!iso) return DASH;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return DASH;
  return date.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  });
};

/** One label and its value. `null` prints a dash. */
export type ReportField = {
  label: string;
  value: string | null;
  // A code or number: monospace, so 0 and O cannot be confused.
  mono?: boolean;
  strong?: boolean;
};

export type ReportSection =
  // Free text, shown as written: line breaks are kept.
  | { title: string; kind: 'text'; body: string | null }
  // A table of label/value pairs, one or two per row.
  | { title: string; kind: 'fields'; rows: ReportField[][] };

/** What every report's masthead and footer print. */
export type ReportHeader = {
  orgName: string;
  // "NCR-2026-00012 Rev 1", printed top right and in the footer.
  number: string;
  // What the barcode encodes: the number without punctuation, as the receiving label prints it.
  barcodeValue: string;
  issueDate: string | null;
};

/** A report's content: its header, its key facts (one or two per row) and its sections. */
export type ReportContent = ReportHeader & {
  details: ReportField[][];
  sections: ReportSection[];
};

const RULE = '0.75pt solid #1e293b';

const valueCell = (field: ReportField, colspan: number): string => {
  const classes = [field.mono ? 'mono' : '', field.strong ? 'strong' : ''].filter(
    Boolean,
  );
  const span = colspan > 1 ? ` colspan="${colspan}"` : '';
  const cls = classes.length > 0 ? ` class="${classes.join(' ')}"` : '';
  return `<td${span}${cls}>${field.value ? escapeHtml(field.value) : DASH}</td>`;
};

/** A row of one field spans the value across the table; a row of two splits it. */
const fieldRows = (rows: ReportField[][]): string =>
  rows
    .map((row) => {
      const cells = row
        .map(
          (field) =>
            `<th>${escapeHtml(field.label)}</th>${valueCell(field, row.length === 1 ? 3 : 1)}`,
        )
        .join('');
      return `<tr>${cells}</tr>`;
    })
    .join('');

/**
 * A field table with a fixed four-column grid (label, value, label, value), so a table of
 * single-field rows lines its labels up with a table of pairs instead of sizing itself to its
 * content.
 */
export const fieldTable = (rows: ReportField[][]): string =>
  `<table class="fields"><colgroup><col class="c-label"><col class="c-value">` +
  `<col class="c-label"><col class="c-value"></colgroup>${fieldRows(rows)}</table>`;

/** One numbered section: free text in a box, or a field table. */
export const renderSection = (section: ReportSection, index: number): string => {
  const heading = `<h3 class="section-title">${index + 1}. ${escapeHtml(section.title)}</h3>`;
  if (section.kind === 'text') {
    const body = section.body?.trim();
    return `<section class="section">${heading}<div class="text-block">${
      body ? escapeHtml(body) : DASH
    }</div></section>`;
  }
  return `<section class="section">${heading}${fieldTable(section.rows)}</section>`;
};

/**
 * Point sizes, because this is paper. `@page` owns the margin, so the body has none.
 * `page-break-inside: avoid` on rows and sections, so a long description moves to the next page
 * whole rather than being cut through a line, which is what the browser screenshot used to do.
 */
export const REPORT_STYLES = `
  @page { size: A4; margin: 14mm 12mm; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  /* 1px clear of the right margin. A4's printable width is not a whole number of CSS pixels, so
     Chrome rounds a full-width box out past it and the page clip shaves most of the box's right
     border off: it printed at a third of the left's weight. */
  body {
    font-family: ${PDF_MONO};
    padding-right: 1px;
    color: #0f172a;
    font-size: 8.5pt;
    line-height: 1.4;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  p, h1, h2, h3 { margin: 0; }

  .masthead {
    display: flex; align-items: flex-start; justify-content: space-between; gap: 14pt;
    padding-bottom: 8pt; border-bottom: 1.5pt solid #0f172a;
  }
  .org { font-size: 12pt; font-weight: 700; }
  .title { font-size: 10pt; font-weight: 700; margin-top: 2pt; text-transform: uppercase;
           letter-spacing: .3pt; }
  .masthead-right { flex: none; width: 130pt; text-align: right; }
  .number { font-size: 9pt; font-weight: 700; white-space: nowrap; }
  .issued { font-size: 7.5pt; color: #475569; margin-top: 2pt; }
  .barcode { margin-top: 4pt; }

  table.fields { width: 100%; table-layout: fixed; border-collapse: collapse; margin-top: 10pt;
                 border: ${RULE}; }
  col.c-label { width: 22%; }
  col.c-value { width: 28%; }
  table.fields th, table.fields td { border: ${RULE}; padding: 4pt 5pt; vertical-align: top;
                                     text-align: left; }
  table.fields th { font-weight: 400; background: #f8fafc; color: #334155; }
  table.fields td { white-space: pre-wrap; word-break: break-word; }
  table.fields td.mono { word-break: break-all; }
  table.fields td.strong { font-weight: 700; }
  tr { page-break-inside: avoid; }

  .section { margin-top: 12pt; page-break-inside: avoid; }
  .section-title { font-size: 7.5pt; font-weight: 700; text-transform: uppercase;
                   letter-spacing: .4pt; color: #334155; }
  .section table.fields { margin-top: 4pt; }
  .text-block { margin-top: 4pt; padding: 6pt 7pt; border: ${RULE}; background: #f8fafc;
                white-space: pre-wrap; word-break: break-word; }

  .footer { margin-top: 14pt; padding-top: 6pt; border-top: ${RULE}; font-size: 7pt;
            color: #64748b; display: flex; justify-content: space-between; }
`;

/** The top of every report: org and title on the left; number, issue date and barcode right. */
export const reportMasthead = (header: ReportHeader, title: string): string => `
  <header class="masthead">
    <div>
      <h1 class="org">${escapeHtml(header.orgName)}</h1>
      <h2 class="title">${escapeHtml(title)}</h2>
    </div>
    <div class="masthead-right">
      <p class="number">${escapeHtml(header.number)}</p>
      <p class="issued">Issue date: ${escapeHtml(formatReportDate(header.issueDate))}</p>
      <div class="barcode">${barcodeSvg('code128', header.barcodeValue, {
        width: '100%',
        height: '24pt',
      })}</div>
    </div>
  </header>`;

/**
 * The foot of every report: its number, and the day it was rendered. `generatedAt` is printed but
 * kept out of the stored file's hash, so the render date never forces a re-render on its own.
 */
export const reportFooter = (header: ReportHeader, generatedAt: Date): string => `
  <footer class="footer">
    <span>${escapeHtml(header.number)}</span>
    <span>Generated ${escapeHtml(formatReportDate(generatedAt.toISOString()))}</span>
  </footer>`;

/**
 * The page around a report's body: one self-contained HTML document (no remote assets, so the
 * renderer's `waitUntil: 'load'` is enough). `lang` and the charset are not decoration: without
 * them a renderer guesses, and the first thing it gets wrong is a symbol like ± or ₹.
 */
export const reportDocument = (input: {
  documentTitle: string;
  body: string;
  // A report's own additions to REPORT_STYLES, when it needs any.
  extraStyles?: string;
}): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(input.documentTitle)}</title>
<style>${pdfFontFaces({ mono: true })}${REPORT_STYLES}${input.extraStyles ?? ''}</style>
</head>
<body>${input.body}
</body>
</html>`;
