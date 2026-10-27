import { escapeHtml } from '../../shared/html.js';
import { PDF_MONO, pdfFontFaces } from '../../shared/pdf/fonts.js';
import {
  PO_PI_DOCUMENT_COPY,
  poPiMoney,
  type PoPiDocument,
  type PoPiDocumentLine,
  type PoPiPartyLines,
} from './po-pi.document.js';

/**
 * The printed sheet, as one self-contained HTML document.
 *
 * Ported from `PoPiDocumentModal.component.tsx`, which drew the same sheet in React so
 * `html2canvas` could screenshot it. The layout is deliberately the same — a buyer who has seen
 * one of these should recognise the next — but the output is no longer a raster image: rendered
 * through a real engine this is vector PDF with selectable, searchable, copyable text.
 *
 * Self-contained on purpose: no stylesheet link, no web font, no remote image. A renderer that
 * has to fetch something can fail halfway and emit a half-styled document, and this one is signed
 * by both sides. The only cost is that the CSS lives inline here instead of in a file.
 *
 * Every interpolated value goes through `escapeHtml`. The single exception is the terms &
 * conditions body, which is stored HTML — `org-terms` sanitises it on write to a tag allowlist
 * with no attributes — and is inlined as markup on purpose; see `termsPage`.
 */

/**
 * Inline border colours rather than CSS variables, for the reason the React sheet used them: a
 * solid hex prints the same on every renderer, and a document both parties sign is not the place
 * to find out how one of them resolves a custom property.
 */
const RULE = '1px solid #0f172a';
/** Heavier than RULE: it closes the priced table and opens the parties, a change of section. */
const HEAVY_RULE = '2px solid #0f172a';

/** An em dash where the React sheet printed one — a field that is genuinely absent. */
const DASH = '—';

const text = (value: string | null | undefined): string =>
  value ? escapeHtml(value) : DASH;

/**
 * One party block. A null party prints "Not recorded" rather than an empty box, which is what an
 * agreement raised before the snapshots existed honestly looks like.
 */
const partyBlock = (title: string, party: PoPiPartyLines | null): string => {
  const body = party
    ? [
        party.name ? `<p class="party-name">${escapeHtml(party.name)}</p>` : '',
        ...party.lines.map((line) => `<p class="party-line">${escapeHtml(line)}</p>`),
      ].join('')
    : '<p class="party-empty">Not recorded</p>';

  return `<div class="party"><p class="party-title">${escapeHtml(title)}</p>${body}</div>`;
};

/** One priced row. `money` is bound to the document's currency by the caller. */
const lineRow = (
  line: PoPiDocumentLine,
  index: number,
  money: (amount: number) => string,
): string =>
  `<tr>
      <td>${index + 1}</td>
      <td>${escapeHtml(line.material)}</td>
      <td class="mpn">${text(line.partNumber)}${
        line.materialCode
          ? `<span class="ipn">${escapeHtml(line.materialCode)}</span>`
          : ''
      }</td>
      <td class="num">${line.quantity}</td>
      <td>${escapeHtml(line.uom)}</td>
      <td>${text(line.packaging)}</td>
      <td class="num nowrap">${escapeHtml(money(line.unitPrice))}</td>
      <td class="num nowrap">${escapeHtml(money(line.amount))}</td>
    </tr>`;

/**
 * The priced table, its summary row and the tax/total pair.
 *
 * `hasTax` decides the shape rather than the content: with no tax the summary row carries the
 * total outright, because a "Subtotal" that equals the total and a zero GST line beneath it is
 * two rows saying one thing.
 */
const lineTable = (document: PoPiDocument, money: (amount: number) => string): string => {
  const hasTax = document.tax !== null && document.tax !== 0;
  const headings = ['Line', 'Material', 'MPN / Component Type'];

  const taxRows = hasTax
    ? `<tr>
          <td colspan="5"></td>
          <td colspan="2">${escapeHtml(document.taxLabel)}</td>
          <td class="num nowrap">${escapeHtml(money(document.tax ?? 0))}</td>
        </tr>
        <tr class="bold">
          <td colspan="5"></td>
          <td colspan="2" class="rule-top">Total</td>
          <td class="num nowrap rule-top">${escapeHtml(money(document.total ?? 0))}</td>
        </tr>`
    : '';

  return `<table class="lines">
      <thead>
        <tr>
          ${headings.map((h) => `<th>${escapeHtml(h)}</th>`).join('')}
          <th class="num">Qty</th>
          <th>UOM</th>
          <th>Supplier Packaging</th>
          <th class="num">Unit Price</th>
          <th class="num">Amount</th>
        </tr>
      </thead>
      <tbody>
        ${document.lines.map((line, index) => lineRow(line, index, money)).join('')}
        <tr class="bold">
          <td colspan="3" class="rule-top pad">${escapeHtml(document.lineSummary)}</td>
          <td colspan="2" class="num rule-top pad">${escapeHtml(document.quantitySummary ?? '')}</td>
          <td colspan="2" class="rule-top pad">${hasTax ? 'Subtotal' : ''}</td>
          <td class="num nowrap rule-top pad">${escapeHtml(
            money(hasTax ? (document.subtotal ?? 0) : (document.total ?? 0)),
          )}</td>
        </tr>
        ${taxRows}
      </tbody>
    </table>`;
};

/**
 * The handling instructions, one paragraph per component line that has any.
 *
 * A field with no value prints a blank rule rather than a dash. The reasoning was a printed
 * paper the handler wrote on at the bench, where a rule says "fill this in" and a dash says
 * "nothing to say" — ESD was the field it was written for, and that one is gone. It still
 * holds for MSL, which the catalogue genuinely does not always know.
 */
const handlingSection = (document: PoPiDocument): string => {
  const rows = document.lines
    .map((line, index) => ({ line, number: index + 1 }))
    .filter(({ line }) => line.handling.length > 0);
  if (rows.length === 0) return '';

  const body = rows
    .map(({ line, number }) => {
      const fields = line.handling
        .map(
          (field) =>
            `${escapeHtml(field.label)}:${
              field.value
                ? ` ${escapeHtml(field.value)}`
                : '<span class="write-in"></span>'
            }`,
        )
        .join('<span class="sep"> · </span>');
      return `<div class="handling-row">
          <p class="handling-head">Line ${number} — ${text(line.partNumber ?? line.material)}</p>
          <p class="handling-fields">${fields}</p>
        </div>`;
    })
    .join('');

  return `<div class="section">
      <h2 class="section-title">${escapeHtml(PO_PI_DOCUMENT_COPY.handlingTitle)}</h2>
      <div class="handling">${body}</div>
    </div>`;
};

/** The payment and status lines under the table. */
const termsBlock = (document: PoPiDocument): string =>
  document.terms.length === 0
    ? ''
    : `<div class="terms">${document.terms
        .map(
          (line) =>
            `<p>${line
              .map(
                (term) =>
                  `<span class="term-label">${escapeHtml(term.label)}:</span> ${escapeHtml(
                    term.value,
                  )}`,
              )
              .join('<span class="sep"> · </span>')}</p>`,
        )
        .join('')}</div>`;

/**
 * The terms & conditions as the paper's last page.
 *
 * Its own page rather than a section of the first, started with `page-break-before`, and its
 * header repeats the document's number — a loose page has to say what it belongs to.
 *
 * ⚠️ `terms.content` is interpolated as HTML, NOT escaped. It is stored markup that `org-terms`
 * sanitised to a tag allowlist with no attributes when it was saved, which is the only reason
 * this is safe. The allowlist is the control; if it is ever widened, this is the place that
 * inherits the consequence.
 */
const termsPage = (document: PoPiDocument): string => {
  const terms = document.termsAndConditions;
  if (!terms) return '';

  const subtitle = [
    terms.title ? escapeHtml(terms.title) : null,
    terms.effectiveDate
      ? escapeHtml(PO_PI_DOCUMENT_COPY.termsEffective(terms.effectiveDate))
      : null,
  ]
    .filter(Boolean)
    .join('<span class="sep"> · </span>');

  return `<section class="sheet terms-sheet">
      <header class="masthead">
        <div>
          <p class="eyebrow">${escapeHtml(
            PO_PI_DOCUMENT_COPY.termsAttached(document.title, document.reference),
          )}</p>
          <h1 class="title">${escapeHtml(PO_PI_DOCUMENT_COPY.termsTitle)}</h1>
        </div>
        <div class="masthead-right">
          <p class="eyebrow">${escapeHtml(document.numberLabel)}</p>
          <p class="reference">${escapeHtml(document.reference)}</p>
        </div>
      </header>
      ${subtitle ? `<p class="terms-subtitle">${subtitle}</p>` : ''}
      <div class="terms-body">${terms.content}</div>
    </section>`;
};

/**
 * The stylesheet. Point sizes rather than pixels, because this is paper: a `pt` means the same
 * thing to a print engine whatever it assumes a CSS pixel is.
 *
 * `@page` owns the margin, so the sheet itself has none — margins set on the body are applied
 * once, to the first page only, and every page after it comes out flush to the edge.
 */
const STYLES = `
  @page { size: A4; margin: 12mm 10mm; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  /* 1px clear of the right margin. A4's printable width is not a whole number of CSS pixels, so
     Chrome rounds a full-width box out past it and the page clip shaves most of the box's right
     border off: it printed at a third of the left's weight. */
  body {
    font-family: ${PDF_MONO};
    padding-right: 1px;
    color: #0f172a;
    font-size: 8pt;
    line-height: 1.35;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  p, h1, h2 { margin: 0; }
  .sheet { border: ${RULE}; padding: 14pt 16pt; }
  .terms-sheet { page-break-before: always; margin-top: 0; }

  .masthead {
    display: flex; align-items: flex-start; justify-content: space-between;
    gap: 12pt; padding-bottom: 8pt; border-bottom: ${RULE};
  }
  .masthead-right { text-align: right; flex: none; }
  .eyebrow { font-size: 7pt; text-transform: uppercase; letter-spacing: .4pt; color: #475569; }
  .title {
    font-size: 13pt; font-weight: 700; text-transform: uppercase;
    letter-spacing: .4pt; margin-top: 2pt; white-space: nowrap;
  }
  .reference { font-size: 11pt; font-weight: 700; margin-top: 2pt; white-space: nowrap; }

  .meta { margin-top: 8pt; }
  .meta p { font-size: 8pt; }
  .meta .muted { font-size: 7.5pt; color: #475569; margin-top: 2pt; }
  .bold, .meta b { font-weight: 700; }

  table.lines { width: 100%; border-collapse: collapse; margin-top: 10pt; font-size: 7.5pt; }
  table.lines th {
    text-align: left; vertical-align: bottom; font-weight: 700;
    padding: 0 2pt 4pt; border-bottom: ${RULE};
  }
  table.lines td { padding: 4pt 2pt; vertical-align: top; }
  table.lines .num { text-align: right; }
  table.lines .nowrap { white-space: nowrap; }
  table.lines .mpn { word-break: break-all; }
  /* The buyer's own part code, under the MPN it belongs to. Its own line and quieter than the
     MPN, so a reader who does not use part codes reads past it. Absent entirely when there is
     none, which is most documents. */
  table.lines .ipn { display: block; margin-top: 2pt; font-size: 7pt; color: #475569; }
  table.lines .rule-top { border-top: ${RULE}; }
  table.lines .pad { padding-top: 6pt; padding-bottom: 6pt; }
  /* Repeat the header on every page a long BOM spills onto, and never split a row. */
  thead { display: table-header-group; }
  tr { page-break-inside: avoid; }

  .no-quote { margin-top: 10pt; padding: 8pt 0; font-size: 7.5pt; color: #475569;
              border-top: ${RULE}; border-bottom: ${RULE}; }

  .parties { display: flex; gap: 18pt; margin-top: 12pt; padding-top: 8pt;
             border-top: ${HEAVY_RULE}; page-break-inside: avoid; }
  .party { flex: 1; min-width: 0; }
  .party-title { font-size: 7pt; font-weight: 700; text-transform: uppercase;
                 letter-spacing: .5pt; color: #64748b; }
  .party-name { font-size: 8pt; font-weight: 700; margin-top: 2pt; }
  .party-line { font-size: 7.5pt; color: #334155; }
  .party-empty { font-size: 7.5pt; color: #64748b; margin-top: 2pt; }

  .section { margin-top: 12pt; page-break-inside: avoid; }
  .section-title { font-size: 7.5pt; font-weight: 700; text-transform: uppercase;
                   letter-spacing: .4pt; padding-bottom: 4pt; border-bottom: ${RULE}; }
  .handling { margin-top: 6pt; }
  .handling-row { margin-top: 7pt; }
  .handling-head { font-size: 7.5pt; font-weight: 700; }
  .handling-fields { font-size: 7pt; line-height: 2; color: #334155; margin-top: 3pt; }
  /* A blank rule the handler writes on once the PO is printed. */
  .write-in { display: inline-block; width: 70pt; border-bottom: ${RULE}; margin-left: 3pt; }
  .sep { color: #64748b; }

  .terms { margin-top: 14pt; font-size: 9pt; line-height: 1.5; }
  .term-label { font-weight: 700; }

  .terms-subtitle { margin-top: 8pt; font-size: 7.5pt; color: #475569; }
  /* Tag selectors only: the stored markup carries no attributes, so it carries no class. */
  .terms-body { margin-top: 10pt; font-size: 7.5pt; line-height: 1.6; color: #1e293b; }
  .terms-body > * + * { margin-top: 6pt; }
  .terms-body h1, .terms-body h2 { font-size: 8pt; font-weight: 700; text-transform: uppercase; }
  .terms-body h3 { font-weight: 700; }
  .terms-body ol { margin: 0; padding-left: 14pt; list-style: decimal; }
  .terms-body ul { margin: 0; padding-left: 14pt; list-style: disc; }
  .terms-body table { width: 100%; border-collapse: collapse; }
  .terms-body td, .terms-body th { border: ${RULE}; padding: 3pt 4pt; }
  .terms-body th { text-align: left; }
`;

/**
 * The whole document as one HTML string, ready for a render engine.
 *
 * `lang` and the charset meta are not decoration: without them a renderer guesses, and the first
 * thing it gets wrong is the rupee sign.
 */
/**
 * Bumped when the sheet's layout or styling changes. It is part of the stored file's hash, so an
 * agreement still in flight picks the new sheet up on its next download; an accepted one keeps
 * the paper that was agreed.
 */
export const PO_PI_DOCUMENT_TEMPLATE_VERSION = 2;

export const renderPoPiDocumentHtml = (document: PoPiDocument): string => {
  const money = (amount: number): string =>
    document.currency ? poPiMoney(amount, document.currency) : DASH;

  const body = document.currency
    ? lineTable(document, money)
    : `<p class="no-quote">The accepted quote is no longer attached to this agreement, so no lines are printed.</p>`;

  const project = document.projectName
    ? ` · Project: <b>${escapeHtml(document.projectName)}</b>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(`${document.title} ${document.reference}`)}</title>
<style>${pdfFontFaces({ mono: true })}${STYLES}</style>
</head>
<body>
<section class="sheet">
  <header class="masthead">
    <div>
      <p class="eyebrow">${escapeHtml(document.buyerName)}</p>
      <h1 class="title">${escapeHtml(document.title)}</h1>
    </div>
    <div class="masthead-right">
      <p class="eyebrow">${escapeHtml(document.numberLabel)}</p>
      <p class="reference">${escapeHtml(document.reference)}</p>
    </div>
  </header>

  <div class="meta">
    <p>Supplier: <b>${escapeHtml(document.supplierName)}</b>${project}</p>
    <p class="muted">Buyer: <b>${escapeHtml(document.buyerName)}</b></p>
  </div>

  ${body}

  <div class="parties">
    ${partyBlock('Bill To', document.billTo)}
    ${partyBlock('Ship To', document.shipTo)}
    ${document.kind === 'pi' ? partyBlock('Seller', document.seller) : ''}
  </div>

  ${handlingSection(document)}
  ${termsBlock(document)}
</section>
${termsPage(document)}
</body>
</html>`;
};

/**
 * The filename a browser saves this as. The strip list is the characters Windows and S3 both
 * object to; the reference itself is a PO number, so what survives is still readable.
 */
export const poPiDocumentFilename = (document: PoPiDocument): string =>
  `${document.reference.replace(/[\\/:*?"<>|#]/g, '-')}.pdf`;
