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
/*
 * The line table's grid. Deliberately the lightest mark on the sheet: it exists to keep a long
 * row readable across eleven columns, not to box anything in. Thin and pale so it guides the eye
 * without competing with the figures or costing a row any height — a 1px slate rule repeated
 * down a forty-line BOM reads as a cage.
 */
const HAIRLINE = '0.5pt solid #cbd5e1';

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

/**
 * Which of the optional columns this document earns.
 *
 * A column appears only when some line on the sheet has something to put in it — so a
 * fabrication PO carries none of the three, and neither does any PI, because `buildPoPiDocument`
 * nulls the buyer's fields there rather than the renderer branching on `kind`.
 *
 * The cost of this is that the summary row's colspans can no longer be literals; `lineTable`
 * computes them from the same object. That is the one reason the buyer's part code used to be
 * stacked under the MPN instead of having a column of its own.
 */
/** `pcb_assembly` -> `Pcb Assembly`. The wire carries the raw `line_kind`, so every renderer
 *  spells it for itself rather than the API deciding how it reads. */
const titleCase = (lineKind: string): string =>
  lineKind
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');

type Columns = {
  ipn: boolean;
  make: boolean;
  msl: boolean;
  dateCode: boolean;
  coc: boolean;
  taxCode: boolean;
  description: boolean;
};

const columnsFor = (lines: PoPiDocumentLine[]): Columns => ({
  ipn: lines.some((line) => line.materialCode !== null),
  make: lines.some((line) => line.make !== null),
  msl: lines.some((line) => line.msl !== null),
  dateCode: lines.some((line) => line.dateCodeMaxAgeMonths !== null),
  coc: lines.some((line) => line.cocRequired),
  taxCode: lines.some((line) => line.taxCode !== null),
  description: lines.some((line) => line.description !== null),
});

/**
 * How much catalogue description the sheet will carry.
 *
 * Distributor text runs to a paragraph — a single line in testing held 230 characters of
 * parametrics — and a purchase order is a commercial document, not a datasheet. What identifies
 * the part is the part number beside it; the description is there so a reader recognises what
 * they are looking at, which the first line and a half does.
 *
 * Cut on a word boundary where there is one near the limit, so the text does not end mid-token.
 */
const DESCRIPTION_MAX = 160;

const trimmed = (value: string): string => {
  if (value.length <= DESCRIPTION_MAX) return value;
  const cut = value.slice(0, DESCRIPTION_MAX);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > DESCRIPTION_MAX - 24 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
};

/**
 * `MSL 1` stays as it is; `Not Applicable` becomes `MSL Not Applicable`.
 *
 * Both catalogues mix self-describing values with bare ones — `MSL 2` and `RoHS Compliant`
 * alongside `Not Applicable` and `Unknown`. Prefixing unconditionally gives `RoHS RoHS
 * Compliant`; not prefixing at all gives a line reading `Not Applicable · Not Applicable`,
 * where neither says which classification it answers.
 */
const labelled = (label: string, value: string): string =>
  value.toLowerCase().startsWith(label.toLowerCase()) ? value : `${label} ${value}`;

/**
 * What identifies the part, stacked in one cell: the part number, then the two facts that
 * qualify it rather than describe it.
 *
 * Three lines at most, each dropped when empty, so an unremarkable part is one line tall. The
 * manufacturer, the MSL and the description used to live here too; each now has a column of its
 * own, which lets a reader compare one fact down the page instead of hunting for it inside a
 * paragraph that was a different shape on every row.
 *
 * RoHS stays because it belongs to the part number directly — it is a property of that exact
 * MPN — and because it is one short token that would waste a column of its own.
 */
const partDetails = (line: PoPiDocumentLine): string => {
  const rows: string[] = [`<span class="pd-id">${escapeHtml(line.partNumber)}</span>`];

  if (line.rohsStatus) {
    rows.push(
      `<span class="pd-sub">${escapeHtml(labelled('RoHS', line.rohsStatus))}</span>`,
    );
  }

  if (line.minShelfLifeRemainingPct !== null) {
    rows.push(
      `<span class="pd-sub">Shelf life ≥ ${line.minShelfLifeRemainingPct}% remaining</span>`,
    );
  }

  return rows.join('');
};

/** One priced row. `money` is bound to the document's currency by the caller. */
const lineRow = (
  line: PoPiDocumentLine,
  index: number,
  money: (amount: number) => string,
  cols: Columns,
): string =>
  `<tr>
      <td>${index + 1}</td>
      ${cols.ipn ? `<td class="col-ipn">${text(line.materialCode)}</td>` : ''}
      <td class="mpn col-part">${partDetails(line)}</td>
      ${cols.make ? `<td class="col-make">${text(line.make)}</td>` : ''}
      ${
        /*
         * MSL has THREE states and they must read differently. A level prints as it is stored —
         * the values are self-describing (`MSL 2`, `Not Applicable`) so `labelled` only prefixes
         * the ones that are not. A null is NOT the same as `Not Applicable`: it means nobody
         * classified the part, which on 52 of 292 catalogue components is the honest answer, and
         * it prints a rule to write on rather than a silence that would read as "no requirement".
         */
        cols.msl
          ? `<td class="col-msl">${
              line.msl
                ? escapeHtml(labelled('MSL', line.msl))
                : '<span class="write-in"></span>'
            }</td>`
          : ''
      }
      <td class="num">${line.quantity}</td>
      <td>${text(line.uom)}</td>
      <td class="col-pack">${text(line.packaging)}</td>
      ${
        cols.dateCode
          ? `<td class="nowrap">${
              line.dateCodeMaxAgeMonths === null
                ? DASH
                : `≤ ${line.dateCodeMaxAgeMonths}mo`
            }</td>`
          : ''
      }
      ${cols.coc ? `<td>${line.cocRequired ? 'Yes' : ''}</td>` : ''}
      ${cols.taxCode ? `<td class="col-tax">${text(line.taxCode)}</td>` : ''}
      <td class="num nowrap">${escapeHtml(money(line.unitPrice))}</td>
      <td class="num nowrap">${escapeHtml(money(line.amount))}</td>
      ${
        cols.description
          ? `<td class="desc">${line.description ? escapeHtml(trimmed(line.description)) : DASH}</td>`
          : ''
      }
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
  const cols = columnsFor(document.lines);

  /*
   * The summary row has to span the same columns the header does, and three of them are
   * optional, so these are counted rather than written down. Getting one wrong shifts the
   * totals out from under their own headings.
   */
  // Line, [IPN], Part Details, [Make], [MSL]
  const identitySpan = 2 + (cols.ipn ? 1 : 0) + (cols.make ? 1 : 0) + (cols.msl ? 1 : 0);
  // Packaging, [Date Code], [CoC], [HSN / SAC], Unit Price
  const labelSpan =
    2 + (cols.dateCode ? 1 : 0) + (cols.coc ? 1 : 0) + (cols.taxCode ? 1 : 0);
  // Everything, for the full-width rows: + Qty, UOM + Amount + [Description]
  const tableWidth = identitySpan + 2 + labelSpan + 1 + (cols.description ? 1 : 0);

  const taxRows = hasTax
    ? `<tr>
          <td colspan="${identitySpan + 2}"></td>
          <td colspan="${labelSpan}">${escapeHtml(document.taxLabel)}</td>
          <td class="num nowrap">${escapeHtml(money(document.tax ?? 0))}</td>
          ${cols.description ? '<td></td>' : ''}
        </tr>
        <tr class="bold">
          <td colspan="${identitySpan + 2}"></td>
          <td colspan="${labelSpan}" class="rule-top">Total</td>
          <td class="num nowrap rule-top">${escapeHtml(money(document.total ?? 0))}</td>
          ${cols.description ? '<td class="rule-top"></td>' : ''}
        </tr>`
    : '';

  return `<table class="lines">
      <thead>
        <tr>
          <th>Line</th>
          ${cols.ipn ? '<th class="col-ipn">IPN</th>' : ''}
          <th class="col-part">Part Details</th>
          ${cols.make ? '<th class="col-make">Make</th>' : ''}
          ${cols.msl ? '<th class="col-msl">MSL</th>' : ''}
          <th class="num">Qty</th>
          <th>UOM</th>
          <th class="col-pack">Packaging</th>
          ${cols.dateCode ? '<th>Date Code</th>' : ''}
          ${cols.coc ? '<th>CoC</th>' : ''}
          ${cols.taxCode ? '<th class="col-tax">HSN / SAC</th>' : ''}
          <th class="num">Unit Price</th>
          <th class="num">Amount</th>
          ${/* Last, and it is the only column allowed to be long. */ ''}
          ${cols.description ? '<th class="desc">Description</th>' : ''}
        </tr>
      </thead>
      <tbody>
        ${document.lines
          .map((line, index) => {
            /*
             * A heading whenever the cost group changes — box build only, where the rows are the
             * sub-lines of a group rather than the group itself. The lines arrive in group
             * order, so comparing against the previous row is enough and no grouping pass is
             * needed. Null on every other kind, so nothing is emitted for them.
             *
             * Compared RAW and title-cased only for display: the published field is the
             * `line_kind` enum, so nothing here depends on how it reads in English.
             */
            const previous = index > 0 ? document.lines[index - 1]?.costGroup : null;
            const heading =
              line.costGroup && line.costGroup !== previous
                ? `<tr class="group"><td colspan="${tableWidth}">${escapeHtml(
                    titleCase(line.costGroup),
                  )}</td></tr>`
                : '';
            return heading + lineRow(line, index, money, cols);
          })
          .join('')}
        <tr class="bold">
          <td colspan="${identitySpan}" class="rule-top pad">${escapeHtml(document.lineSummary)}</td>
          <td colspan="2" class="num rule-top pad">${escapeHtml(document.quantitySummary ?? '')}</td>
          <td colspan="${labelSpan}" class="rule-top pad">${hasTax ? 'Subtotal' : ''}</td>
          <td class="num nowrap rule-top pad">${escapeHtml(
            money(hasTax ? (document.subtotal ?? 0) : (document.total ?? 0)),
          )}</td>
          ${cols.description ? '<td class="rule-top pad"></td>' : ''}
        </tr>
        ${taxRows}
        ${
          /*
           * The total spelled out, directly under the figures it restates and spanning the whole
           * table — which is where an invoice carries it, and the only place it reads as a check
           * on the number above rather than as another field.
           *
           * Last, after the tax rows, so it follows whatever the final figure turned out to be.
           */
          document.totalInWords
            ? `<tr class="words"><td colspan="${tableWidth}">${escapeHtml(
                `${PO_PI_DOCUMENT_COPY.amountInWordsLabel} ${document.totalInWords}`,
              )}</td></tr>`
            : ''
        }
      </tbody>
    </table>`;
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
  /*
   * The ONLY margin on the document. It used to be one of two: a frame border round the sheet
   * with its own 14pt/16pt padding sat inside this, so every edge carried ~15.6mm of nothing
   * and a long BOM broke a page earlier than it needed to.
   *
   * The border went and the padding with it — the rules under the masthead and above the totals
   * already divide the sheet, so a box round the whole thing was drawing a boundary the paper's
   * own edge draws for free. Slightly wider than the old page margin because it is now the only
   * one, and a printer that cannot reach 10mm would clip the table.
   */
  @page { size: A4; margin: 14mm 12mm; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body {
    font-family: ${PDF_MONO};
    color: #0f172a;
    font-size: 8pt;
    line-height: 1.35;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  p, h1, h2 { margin: 0; }
  /* No border and no padding: the @page rule owns every edge now. */
  .sheet { padding: 0; }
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

  /* Buyer left, seller right, mirroring the party blocks further down. It was two stacked
     sentences, supplier-then-project followed by buyer, which put the supplier first on the
     buyer's own purchase order and hung the project off the supplier line. */
  .meta {
    display: flex; align-items: flex-start; justify-content: space-between;
    gap: 12pt; margin-top: 8pt;
  }
  .meta-right { text-align: right; }
  .meta-label { font-size: 7pt; text-transform: uppercase; letter-spacing: .5pt; color: #64748b; }
  .meta-name { font-size: 8pt; font-weight: 700; margin-top: 1pt; }
  .bold { font-weight: 700; }

  table.lines { width: 100%; border-collapse: collapse; margin-top: 10pt; font-size: 7.5pt; }
  table.lines th {
    text-align: left; vertical-align: bottom; font-weight: 700;
    padding: 0 3pt 4pt; border-bottom: ${RULE};
  }
  table.lines td { padding: 4pt 3pt; vertical-align: top; }
  /* Vertical rules BETWEEN columns only — the last cell has the sheet's edge to its right, and
     a border there would draw a box the rest of the document does not have. 1pt more side
     padding than before, so a figure never sits against its own rule. */
  table.lines th:not(:last-child), table.lines td:not(:last-child) { border-right: ${HAIRLINE}; }
  /* And between rows, in the body only: the header keeps its own heavier rule, and the totals
     row below draws its own. */
  table.lines tbody td { border-bottom: ${HAIRLINE}; }
  table.lines .num { text-align: right; }
  table.lines .nowrap { white-space: nowrap; }
  table.lines .mpn { word-break: break-all; }

  /*
   * Column widths. Only the text columns get one; the numerics are left to size themselves,
   * since a figure is as wide as it is.
   *
   * These are hints under auto layout, not a fixed grid — the table has thirteen columns at most
   * and five of them are conditional, so a fixed set of percentages would be wrong on most
   * documents. The browser still balances; this only tells it which columns deserve the room.
   *
   * What it fixes: MSL was the widest text column on the sheet because its cell was set never
   * to wrap, so the one row reading "MSL Not Applicable" set the width for all of them — IPN was
   * squeezed hard enough to break a 15-character part code across four lines. Width went to the
   * columns that carry no information and away from the two that identify the part.
   *
   * Everything here wraps. A value that needs two lines takes two lines; it does not widen its
   * column and squeeze its neighbours, which is how one long make name reflowed a whole sheet.
   */
  /* The total in words. Quiet and italic: it restates the figure above rather than adding to
     it, and a reader checking the number should land on the number first. */
  table.lines tr.words td {
    padding-top: 6pt; font-size: 7pt; font-style: italic; color: #334155;
    border-bottom: none;
  }
  table.lines .col-ipn { width: 10%; overflow-wrap: anywhere; }
  table.lines .col-part { width: 18%; }
  table.lines .col-make { width: 9%; overflow-wrap: anywhere; }
  table.lines .col-msl { width: 6%; overflow-wrap: anywhere; }
  table.lines .col-pack { width: 6%; overflow-wrap: anywhere; }
  /* A code, so it never wraps mid-digit — an HSN broken across two lines reads as two numbers. */
  table.lines .col-tax { width: 7%; white-space: nowrap; }
  /* The one column allowed to run long, and the only one given a width.
     Auto layout would otherwise hand a 160-character description most of the table and squeeze
     the figures beside it; a width caps it and the wrap rule makes the overflow fall to the
     next line inside the cell instead of widening the row. */
  table.lines .desc { width: 20%; word-wrap: break-word; color: #475569; }
  /* The identity stack. The first line is the part; everything under it qualifies that line
     and is set quieter, so a reader scanning for part numbers reads past the rest. Each is
     dropped when empty, so an unremarkable line is one line tall. */
  table.lines .pd-id { display: block; }
  table.lines .pd-sub { display: block; margin-top: 2pt; font-size: 7pt; color: #475569; }
  /* A cost group heading above the sub-lines quoted under it. Quiet and uppercase, so it reads as
     a divider rather than as another priced row. */
  table.lines tr.group td {
    padding-top: 7pt; font-size: 7pt; font-weight: 700;
    text-transform: uppercase; letter-spacing: .4pt; color: #475569;
    /* No rule under a heading: it belongs to the rows beneath it, and a line there would cut it
       off from them. It spans the table, so it has no vertical rules to suppress. */
    border-bottom: none;
  }
  /* The totals row closes the table, so it carries the full rule above it and no hairline
     below — there is nothing after it to be separated from. */
  table.lines .rule-top { border-top: ${RULE}; }
  table.lines tbody tr.bold td { border-bottom: none; }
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
  /* A blank rule for a fact nobody has stated - see partDetails on MSL's three states.
     Narrower than the 70pt it was: it sits inside a table cell now, not in a section of
     its own. */
  .write-in { display: inline-block; width: 26pt; border-bottom: ${RULE}; margin-left: 3pt; }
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
 *
 * 3 — the redesign in docs/45. The table lost its `Material` column and gained `IPN`,
 * `Date Code` and `CoC`, the three of them appearing only when a line has something to put in
 * them; `Supplier Packaging` became `Packaging` and finally prints the offer's own unit and
 * form rather than the literals `pcs` and `ea`; the handling block folded into the identity
 * cell; the masthead carries the project instead of the buyer's name, with the two parties side
 * by side beneath it; the tax ids moved into the party blocks they identify; and box build
 * prints the sub-lines of each cost group rather than one row per group.
 *
 * Most of those move the model as well as the sheet, so the hash would shift for nearly every
 * document anyway. The bump is what covers the rest — an agreement whose model happens to
 * serialise identically, such as one carrying no lines at all, is still drawn on a different
 * sheet and still has to be re-rendered.
 */
export const PO_PI_DOCUMENT_TEMPLATE_VERSION = 3;

export const renderPoPiDocumentHtml = (document: PoPiDocument): string => {
  const money = (amount: number): string =>
    document.currency ? poPiMoney(amount, document.currency) : DASH;

  const body = document.currency
    ? lineTable(document, money)
    : `<p class="no-quote">The accepted quote is no longer attached to this agreement, so no lines are printed.</p>`;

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
      ${
        document.projectName
          ? `<p class="eyebrow">${escapeHtml(document.projectName)}</p>`
          : ''
      }
      <h1 class="title">${escapeHtml(document.title)}</h1>
    </div>
    <div class="masthead-right">
      <p class="eyebrow">${escapeHtml(document.numberLabel)}</p>
      <p class="reference">${escapeHtml(document.reference)}</p>
    </div>
  </header>

  <div class="meta">
    <div>
      <p class="meta-label">Buyer</p>
      <p class="meta-name">${escapeHtml(document.buyerName)}</p>
    </div>
    <div class="meta-right">
      <p class="meta-label">Seller</p>
      <p class="meta-name">${escapeHtml(document.supplierName)}</p>
    </div>
  </div>

  ${body}

  <div class="parties">
    ${partyBlock('Bill To', document.billTo)}
    ${partyBlock('Ship To', document.shipTo)}
    ${document.kind === 'pi' ? partyBlock('Seller', document.seller) : ''}
  </div>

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
