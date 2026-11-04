import { ToWords } from 'to-words';
import type {
  BomType,
  PoPiStatus,
  ProjectType,
} from '../../shared/constants/constants.js';
import type { AcceptedQuoteView, PoPiAgreement } from './po-pi.schema.js';

/**
 * An agreement read onto paper — the document MODEL, with every string already resolved.
 *
 * Ported from the frontend's `buildPoPiDocument` (`Common/PoPi/poPiDocument.data.ts`), which
 * assembled the same model in the browser so `html2canvas` could screenshot it. Moving it here
 * makes the backend the single source of truth for what a PO actually SAYS, rather than one
 * renderer of two: the same model now feeds the stored PDF and, once the frontend stops drawing
 * its own, the screen as well.
 *
 * Pure, like a DTO mapper: no I/O, no DI, no `await`. Everything is read off the agreement — the
 * frozen snapshots and the live accepted quote — and nothing else, for the reason the panels did
 * it too: editing a billing profile after the PO was raised must not rewrite the paper.
 *
 * It renders nothing. `po-pi.document.html.ts` turns this into HTML, and the hash that decides
 * whether a stored PDF is stale is taken over THIS model, so the two can never disagree about
 * what the document contains.
 */

// --- The printed model ------------------------------------------------------

/**
 * Which paper is being printed. The two share one sheet: the PI is the PO's layout with its own
 * title and number, the seller's billing profile beside the buyer's two blocks, and no handling
 * section — that is the buyer's instruction to the handler, not the seller's.
 */
export type PoPiDocumentKind = 'po' | 'pi';

/**
 * A party snapshot read into printable lines. Optional by construction — a snapshot of a sparse
 * row is a sparse snapshot — so `name` can be null and `lines` can be empty.
 */
export type PoPiPartyLines = {
  name: string | null;
  lines: string[];
};

/** A `Label: value` pair; one line of the terms block joins several with a middle dot. */
export type PoPiDocumentTerm = { label: string; value: string };

/**
 * The terms & conditions printed on the last page — the buyer's on a PO, the seller's on a PI.
 * `content` is the stored HTML, which `org-terms` sanitised on write to a tag allowlist with no
 * attributes. It is NOT re-sanitised here: this module is pure and the renderer inlines it as-is.
 */
export type PoPiTermsAndConditions = {
  title: string | null;
  /** Already formatted for print; null when the set carried no date. */
  effectiveDate: string | null;
  content: string;
};

/** One row of the line table. Money is in major units, in the document's own currency. */
export type PoPiDocumentLine = {
  /**
   * WHAT this line is, and the only identity column the sheet has.
   *
   * There was a `material` beside this, and between them they said less than one of them could.
   * It held the literal 'Component' on every sourcing line — including an `other` BOM, where the
   * line is a material and not a component at all — while on the three services it held the
   * row's name and `partNumber` held a restatement of the unit or the category. One of the two
   * columns was doing nothing, and it was not the one named for identity.
   *
   * Sourcing: the MPN, falling back to what the customer typed and then to the item's own name.
   * The services: the cost line's `label` — which is what the vendor typed into the field the
   * quote form calls "label" and a reader calls the part details.
   */
  partNumber: string;
  /**
   * The BUYER's own code for the part, printed under the MPN — their `RO-Res-0000009`.
   *
   * Null unless they already recognise the part, and null on every service line, so a buyer who
   * keeps no part codes never sees it: that is what makes it optional without a setting to
   * maintain. Under the MPN rather than in a column of its own because a column would be blank
   * on most documents and the summary row's colspans would have to be recomputed to hide it.
   *
   * Frozen with the rest of the line. Re-filing a part rewrites the family segment of its code,
   * and a signed document that quietly restated itself afterwards would be the worse outcome;
   * `materialId` on the cost line is what anything resolving the part follows instead.
   */
  materialCode: string | null;
  /** Who makes it, and what it is in words — printed under the identity, not beside it. */
  make: string | null;
  description: string | null;
  /**
   * How the part must be HANDLED, and what the buyer REQUIRED of it. Two different kinds of
   * fact that happen to print together: `msl` and `rohsStatus` are the seller's claim and the
   * catalogue's classification — what the part IS — while the three below are what the
   * customer asked for before anyone quoted.
   *
   * All null / false off the component-sourcing path, and all dropped on a PI: they are the
   * buyer's instruction, and the seller's own invoice does not echo it back.
   */
  msl: string | null;
  rohsStatus: string | null;
  dateCodeMaxAgeMonths: number | null;
  minShelfLifeRemainingPct: number | null;
  cocRequired: boolean;
  /**
   * The line's tax heading — HSN for goods, SAC for services.
   *
   * Already frozen on the offer when it was priced and already published on the cost line; the
   * document simply never read it. It belongs on the paper because an invoice is where a rate is
   * justified: a reader checking the GST has to see which heading each line was taxed under, and
   * a BOM legitimately spans several.
   *
   * Printed on BOTH papers, unlike the buyer's requirements — the PI is the one that needs it
   * most.
   */
  taxCode: string | null;
  /** Box build only: the RAW cost group this row was quoted under (`pcb_assembly`), printed
   *  title-cased as a heading above the first row that carries it. Null for the other three,
   *  which print a flat list. */
  costGroup: string | null;
  quantity: number;
  /**
   * The unit this line is counted in, as the offer froze it.
   *
   * NULLABLE, and it prints as a dash when it is null. There used to be a fallback — `pcs` for a
   * component line, `ea` for a service one — which was not a fallback at all but the normal
   * path, because the document never read the offer's own unit. It does now, and the 376 of
   * 6,092 sourcing offers written before the column existed genuinely have none: printing `pcs`
   * for them would be a confident claim about a line that may have been quoted per metre.
   *
   * An absent fact reads as absent, the same way an absent packaging, MPN or party does.
   */
  uom: string | null;
  packaging: string | null;
  unitPrice: number;
  amount: number;
};

/** The purchase order (or proforma invoice) as it is printed. */
export type PoPiDocument = {
  id: string;
  kind: PoPiDocumentKind;
  title: string;
  numberLabel: string;
  /** The PO number on a PO, the PI number on a PI. */
  reference: string;
  buyerName: string;
  supplierName: string;
  projectName: string | null;
  /** Null when the agreement arrived without a quote — the table is then left out entirely. */
  currency: string | null;
  lines: PoPiDocumentLine[];
  lineSummary: string;
  quantitySummary: string | null;
  subtotal: number | null;
  tax: number | null;
  taxLabel: string;
  total: number | null;
  /**
   * The total spelled out, which is the line every invoice carries under its figures.
   *
   * On the MODEL rather than worked out by the renderer, like the two summaries above: it is
   * part of what the document SAYS, so it belongs to the hash that decides whether a stored PDF
   * is stale. A renderer that computed it would let the words and the figure drift apart across
   * a re-render.
   *
   * Null when there is no quote, since there is no total to spell.
   */
  totalInWords: string | null;
  billTo: PoPiPartyLines | null;
  shipTo: PoPiPartyLines | null;
  /** PI only: the vendor's billing profile as the PI froze it. Always null on a PO. */
  seller: PoPiPartyLines | null;
  /** The payment and status lines under the table — not the terms & conditions below. */
  terms: PoPiDocumentTerm[][];
  /** Its own page at the end. Null on an agreement issued before terms existed. */
  termsAndConditions: PoPiTermsAndConditions | null;
};

/**
 * What one row of this document IS, in a word.
 *
 * Exported because the sheet uses it twice — the summary counts them, the identity column is
 * headed with one — and because the screen has to reach the same answer. Two renderers deciding
 * this separately is how the printed PO and the panel beside it end up disagreeing.
 */
export type PoPiLineNoun = 'Component Type' | 'Part' | 'Item' | 'Line';

/**
 * Which noun a document's rows earn.
 *
 * Only component sourcing has anything but 'Line', and WITHIN it the BOM kind decides: an
 * electrical BOM's rows are component types, a mechanical BOM's are parts, an `other` BOM's are
 * items somebody typed. A sourcing project whose BOM kind is unknown falls back to 'Item', the
 * weakest of the three claims — never to 'Component Type', which is the one that can be wrong.
 */
export const poPiLineNoun = (
  projectType?: ProjectType | null,
  bomType?: BomType | null,
): PoPiLineNoun => {
  if (projectType !== 'component_sourcing') return 'Line';
  if (bomType === 'electrical') return 'Component Type';
  if (bomType === 'mechanical') return 'Part';
  return 'Item';
};

export type PoPiDocumentContext = {
  projectName?: string | null;
  /** Defaults to 'po'. Which PAPER this is, not which project it is for. */
  kind?: PoPiDocumentKind;
  /*
   * Which project raised it. The sheet uses it for one thing — whether a row is a bought PART
   * or work performed — which decides what the lines are CALLED, both in the summary and in
   * the identity column's heading.
   *
   * It belongs here, not on each row, because every row of one document shares it. It used to
   * be inferred per row from `unitType === 'component'`, a field that otherwise held the unit
   * and was retired once `uom` carried that properly. The inference could not be fixed in
   * place: an `other` BOM line has no make, no MSL and no part code, so nothing about the row
   * itself distinguishes a material the buyer typed from a service the vendor performs.
   */
  projectType?: ProjectType;
  /*
   * Which kind of BOM a sourcing project holds. Null on the other three, which have no BOM.
   *
   * `projectType` alone cannot name what the sheet lists. All three BOM kinds are
   * `component_sourcing`, but only an ELECTRICAL BOM lists components: a mechanical BOM lists
   * parts, and an `other` BOM lists items the customer typed by hand. Printing "Component
   * Types" over either of those is the same error the deleted `componentMaterial: 'Component'`
   * constant made on every row — and 12 agreements are live today carrying it.
   */
  bomType?: BomType | null;
};

/**
 * A component-sourcing row of `costBreakdown`. Every kind sends the same five fields; sourcing
 * adds the four a buyer checks before signing for a basket of parts. The whole breakdown arrives
 * `unknown` (it differs per kind), so this is what a row is NARROWED to, never what it is trusted
 * to be — see `documentLines`.
 */
type CostLine = {
  label?: unknown;
  quantity?: unknown;
  unitCost?: unknown;
  uom?: { symbol?: unknown } | null;
  packaging?: { name?: unknown } | null;
  make?: unknown;
  description?: unknown;
  msl?: unknown;
  rohsStatus?: unknown;
  materialCode?: unknown;
  dateCodeMaxAgeMonths?: unknown;
  minShelfLifeRemainingPct?: unknown;
  cocRequired?: unknown;
  costGroup?: unknown;
  taxCode?: unknown;
};

// --- The words on the paper -------------------------------------------------

/**
 * The printed document's copy, mirroring the frontend's `PO_PI_DOCUMENT_COPY`. Kept here rather
 * than imported from anywhere shared because the two repositories do not share code — when the
 * frontend stops rendering its own, its copy of these strings is deleted, not reconciled.
 */
export const PO_PI_DOCUMENT_COPY = {
  title: 'Purchase Order',
  numberLabel: 'PO No.',
  piTitle: 'Proforma Invoice',
  piNumberLabel: 'PI No.',
  termsTitle: 'Terms & Conditions',
  termsEffective: (date: string): string => `Effective ${date}`,
  /** Ties the terms page back to the document it belongs to once the pages are apart. */
  termsAttached: (title: string, reference: string): string =>
    `Attached to ${title} ${reference}`,
  /*
   * `requiredDocuments`, `componentMaterial`, `componentUom` and `serviceUom` all lived here and
   * were deleted.
   *
   * The two units were not fallbacks but the normal path: the document never read the offer's
   * own `uom`, so every sourcing line printed `pcs` and every service line `ea` whatever had
   * been quoted. The unit is read now, and a line without one prints a dash rather than a guess.
   *
   * `requiredDocuments` was a constant nothing could set, identical on every sheet, so it
   * carried no information — a buyer who needs specific documents states that in their terms &
   * conditions, which are already attached. `componentMaterial` printed the literal 'Component'
   * on every sourcing line, including an `other` BOM where the line is a material and not a
   * component at all.
   */

  /** What the quantity summary calls the bucket for lines whose unit was never recorded. Named,
   *  not folded into the largest bucket, so the gap is visible rather than averaged away. */
  unitNotStated: '(no unit)',
  /** Prefixes the spelled-out total. 'Amount' rather than 'Total' because the figure beside it
   *  is already labelled Total, and two Totals read as two different numbers. */
  amountInWordsLabel: 'Amount in words:',
  /*
   * What the sheet calls the things it has just listed.
   *
   * Four nouns, because a sourcing project is not one kind of list. An ELECTRICAL BOM lists
   * component types — distinct part numbers, each at a quantity. A MECHANICAL BOM lists parts:
   * real part numbers, but nothing about them is a component. An `other` BOM lists items, often
   * no more than a name somebody typed. The three services list lines of work performed.
   *
   * Counting types rather than units on a BOM is deliberate; the quantity summary printed
   * beside this one carries the units — `923 Component Types`, `1,700 pcs`.
   */
  lineCount: (count: number, noun: PoPiLineNoun): string =>
    `${count} ${noun}${count === 1 ? '' : 's'}`,
  taxLabel: (gstPct: number | null): string =>
    gstPct === null ? 'GST' : `GST (${gstPct}%)`,
} as const;

/** How the paper states where the handshake stands. A fact about the document, not a next step. */
export const PO_PI_DOCUMENT_STATUS_LABELS: Record<PoPiStatus, string> = {
  po_issued: 'Issued — awaiting supplier acceptance',
  po_accepted: 'Accepted by supplier',
  pi_issued: 'Proforma invoice issued',
  pi_accepted: 'Approved',
  po_rejected: 'Rejected by supplier',
  pi_rejected: 'Proforma invoice rejected',
  cancelled: 'Cancelled',
};

/** Anything not listed prints its own code — a new currency must not render as rupees. */
const CURRENCY_SYMBOLS: Record<string, string> = {
  INR: '₹',
  USD: '$',
  EUR: '€',
  GBP: '£',
};

// --- Formatting -------------------------------------------------------------

/**
 * Every currency keeps two decimals, including rupees.
 *
 * They did not. Rupees printed to the whole rupee, and twice over — `maximumFractionDigits: 0`
 * AND a `Math.round` — so a purchase order read ₹963 against ₹962.50 taken at checkout. On a
 * document both parties sign, a figure that disagrees with the money is worse than an ugly one:
 * the paise are the difference between the paper and the invoice.
 *
 * The amounts arriving here are already rounded to two places per line by the server, in the
 * same order checkout rounds in, so printing them faithfully is the whole job. Nothing here
 * should round again.
 *
 * Both locales are pinned: a document rendered on a server must not read differently because of
 * where that server happens to think it is.
 */
const TWO_PLACES = { minimumFractionDigits: 2, maximumFractionDigits: 2 } as const;
const INR_FORMAT = new Intl.NumberFormat('en-IN', TWO_PLACES);
const USD_FORMAT = new Intl.NumberFormat('en-US', TWO_PLACES);

/** What a missing or unusable value prints as. */
export const EMPTY_VALUE = '-';

/**
 * Money, in the quote's own currency and in MAJOR units — the PO/PI tree carries rupees where
 * the payments tree carries paise, so this is not the checkout formatter and the two must not be
 * swapped.
 */
export const poPiMoney = (
  amount: number | null | undefined,
  currency: string | null,
): string => {
  if (amount == null || !Number.isFinite(amount)) return EMPTY_VALUE;
  const symbol = currency ? (CURRENCY_SYMBOLS[currency] ?? `${currency} `) : '₹';
  /*
   * The branch picks a LOCALE, not a precision — en-IN groups in lakhs, en-US in thousands.
   * It used to decide rounding as well, which is how euros and pounds ended up rounded to the
   * whole unit alongside rupees: anything that was not a dollar took the rupee path.
   */
  return symbol === '$'
    ? `${symbol}${USD_FORMAT.format(amount)}`
    : `${symbol}${INR_FORMAT.format(amount)}`;
};

/** ISO → `24 Jul 2026`. The locale is pinned for the reason the money formats are. */
/**
 * Every date on the sheet, in one format: `15-08-2026`.
 *
 * ONE function for all of them. The two delivery lines used to interpolate the raw column value
 * while the terms block came through here, so a single purchase order printed
 * `Effective 24 Jul 2026` in one place and `Required Delivery 2026-08-15` in another.
 *
 * A date-only value is reformatted by splitting the string, NOT by parsing it into a Date. All
 * three dates this prints — `effective_date`, `required_delivery_date`, `committed_delivery_date`
 * — are `date` columns, which carry no time and no zone. Parsing `2026-08-15` gives UTC midnight,
 * and rendering that in a zone west of UTC prints the 14th. India is east so it would read
 * correctly here and silently shift for a reader anywhere else; splitting cannot drift at all.
 *
 * Anything carrying a time still goes through `Intl`, pinned to the zone the business runs in.
 */
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

const formatDate = (iso: string | null | undefined): string => {
  if (!iso) return EMPTY_VALUE;

  const dateOnly = DATE_ONLY.exec(iso);
  if (dateOnly) return `${dateOnly[3]}-${dateOnly[2]}-${dateOnly[1]}`;

  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return EMPTY_VALUE;
  const parts = new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  }).formatToParts(date);
  const part = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('day')}-${part('month')}-${part('year')}`;
};

/**
 * The total spelled out, for the line every invoice carries under its figures.
 *
 * `to-words` rather than a hand-rolled speller. The hard part is not the words, it is that INR
 * and USD group differently — `12,34,567` is Twelve Lakh where `1,234,567` is One Million — and
 * both are live here, so neither can be the only one. The package carries both, along with the
 * rounding case that catches people out: `999.999` must read One Thousand, not Nine Hundred
 * Ninety Nine and a Hundred Cents.
 *
 * Instances are built once. Each one parses a locale, and this runs per rendered document.
 */
const WORDS_OPTIONS = {
  currency: true,
  ignoreDecimal: false,
  ignoreZeroCurrency: false,
  doNotAddOnly: false,
} as const;

/**
 * A locale per currency, NOT a default.
 *
 * An unknown code falls through to spelling the bare number with its code in front, because the
 * alternative is worse than useless: defaulting to en-US would print "Dollars" on a document
 * denominated in something else, which is a misstatement of the amount payable rather than a
 * formatting slip.
 */
/** The package's own locale union, read off its constructor so the map cannot name a locale it
 *  does not ship. */
type LocaleCode = NonNullable<
  NonNullable<ConstructorParameters<typeof ToWords>[0]>['localeCode']
>;

const CURRENCY_LOCALES: Record<string, LocaleCode> = {
  INR: 'en-IN',
  USD: 'en-US',
  GBP: 'en-GB',
  EUR: 'en-IE',
};

const spellers = new Map<string, ToWords>();

const spellerFor = (localeCode: LocaleCode): ToWords => {
  const existing = spellers.get(localeCode);
  if (existing) return existing;
  const made = new ToWords({ localeCode, converterOptions: { ...WORDS_OPTIONS } });
  spellers.set(localeCode, made);
  return made;
};

/** Spells the number with no currency name attached, for a code we have no locale for. */
const plainSpeller = new ToWords({
  localeCode: 'en-US',
  converterOptions: { currency: false },
});

export const amountInWords = (amount: number, currency: string | null): string | null => {
  if (!Number.isFinite(amount) || currency === null) return null;
  const code = currency.toUpperCase();
  const localeCode = CURRENCY_LOCALES[code];

  try {
    if (!localeCode) return `${code} ${plainSpeller.convert(amount)} Only`;
    return spellerFor(localeCode).convert(amount);
  } catch {
    // A locale the package cannot load must not take the whole document down with it — the
    // figure above is still printed, and this line is a restatement of it.
    return null;
  }
};

// --- Reading the snapshots --------------------------------------------------

/*
 * The snapshots arrive as `unknown` — each is a copy of a row as it was, passed through rather
 * than declared — so they are narrowed here, once, at the only place that reads them. Anything
 * that is not an object degrades to null and the block prints as "not recorded", which is also
 * what an agreement raised before snapshots existed looks like.
 */
const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const asText = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

const asNumber = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;

/** Like `asNumber`, but ABSENT stays absent. A buyer requirement nobody stated is not a
 *  requirement of zero, and printing `≤ 0 months` would be a demand they never made. */
const asOptionalNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/** The billing profile as the PO froze it: who is buying, and under which tax id. */
export const poPiBillingSnapshot = (snapshot: unknown): PoPiPartyLines | null => {
  const row = asRecord(snapshot);
  if (!row) return null;

  const legalName = asText(row.legalName);
  const tradeName = asText(row.tradeName);

  return {
    name: legalName ?? tradeName,
    lines: [
      // The trade name only when it adds something the heading did not already say.
      tradeName && legalName !== tradeName ? tradeName : null,
      asText(row.line1),
      asText(row.line2),
      [asText(row.city), asText(row.state), asText(row.postalCode)]
        .filter(Boolean)
        .join(', ') || null,
      asText(row.country),
      asText(row.email),
      asText(row.phone),
      /*
       * The tax id, last, under the name and address it identifies.
       *
       * It used to print in the terms block at the very bottom, three sections away from the
       * party it belongs to, labelled `Buyer Tax ID:` because nothing down there said whose it
       * was. Inside the block the heading already says, and `poPiTaxLine` prefixes the type —
       * `GSTIN 29AABCA1234F1Z5` — so the label would be a third way of saying the same thing.
       *
       * The seller block reads through this same function, so the PI's SELLER column gains its
       * tax id from this one line. It was never printed anywhere before.
       */
      poPiTaxLine(asText(row.taxId), asText(row.taxIdType)),
    ].filter((line): line is string => Boolean(line)),
  };
};

/** The shipping address as the PO froze it: where the goods go, and who receives them. */
export const poPiShippingSnapshot = (snapshot: unknown): PoPiPartyLines | null => {
  const row = asRecord(snapshot);
  if (!row) return null;

  return {
    name: asText(row.label) ?? asText(row.companyName) ?? asText(row.contactName),
    lines: [
      asText(row.companyName),
      asText(row.line1),
      asText(row.line2),
      [asText(row.city), asText(row.state), asText(row.postalCode)]
        .filter(Boolean)
        .join(', ') || null,
      asText(row.country),
      [asText(row.contactName), asText(row.contactPhone)].filter(Boolean).join(' · ') ||
        null,
      asText(row.details),
    ].filter((line): line is string => Boolean(line)),
  };
};

/**
 * The terms set as the PO or PI froze it — the whole `org_terms` row, of which the paper needs
 * the title, the date and the text. A snapshot with no readable content prints nothing rather
 * than an empty page.
 */
export const poPiTermsSnapshot = (snapshot: unknown): PoPiTermsAndConditions | null => {
  const row = asRecord(snapshot);
  const content = asText(row?.content);
  if (!row || !content) return null;

  const effectiveDate = asText(row.effectiveDate);
  return {
    title: asText(row.title),
    effectiveDate: effectiveDate ? formatDate(effectiveDate) : null,
    content,
  };
};

/**
 * A tax id with its type in front — `GSTIN 29ABCDE1234F1Z5`. Null when there is no id, because a
 * bare type says nothing.
 */
export const poPiTaxLine = (
  taxId: string | null,
  taxIdType: string | null,
): string | null => {
  if (!taxId) return null;
  return taxIdType ? `${taxIdType.toUpperCase()} ${taxId}` : taxId;
};

// --- References -------------------------------------------------------------

/**
 * The fallback for an agreement with no number, which the backend's backfill should have made
 * impossible. Kept so the sheet never prints a PO number under a "PI No." label.
 */
const shortId = (id: string): string => `#${id.split('-')[0]?.toUpperCase() ?? id}`;

export const poPiReference = (
  agreement: Pick<PoPiAgreement, 'id' | 'poNumber'>,
): string => agreement.poNumber ?? shortId(agreement.id);

export const poPiInvoiceReference = (
  agreement: Pick<PoPiAgreement, 'id' | 'piNumber'>,
): string => agreement.piNumber ?? shortId(agreement.id);

// --- The line table ---------------------------------------------------------

/**
 * The line table.
 *
 * Every kind sends the same rows — fabrication included, whose keyed cost object was retired
 * under MCMA because it printed the seller's cost on a document both sides read. Which kind
 * raised the document is the CONTEXT's to say, not a thing guessed from the rows.
 *
 * `costBreakdown` is `unknown` on the agreement, so anything that is not an array prints no lines
 * rather than guessing, and each row's fields are narrowed individually: a malformed row must not
 * put `NaN` on a purchase order.
 */
const documentLines = (costBreakdown: unknown): PoPiDocumentLine[] => {
  if (!Array.isArray(costBreakdown)) return [];

  return (costBreakdown as CostLine[]).map((row) => {
    const quantity = asNumber(row.quantity);
    const unitPrice = asNumber(row.unitCost);

    /*
     * ONE shape for every kind. There were two, told apart by a `unitType` field since
     * retired, and the branch decided far more than it should have: the service arm hardcoded the unit to
     * the literal 'ea' and the packaging to null, so a fabrication line quoted per board in
     * `nos` against a real catalogue row printed `ea` and a dash. Both facts were on the offer
     * the whole time — the branch simply did not look.
     *
     * The unit falls back only when the line genuinely carries no snapshot, which is a row
     * from before the catalogue existed rather than the normal path it used to be.
     */
    return {
      quantity,
      unitPrice,
      amount: quantity * unitPrice,
      partNumber: asText(row.label) ?? EMPTY_VALUE,
      materialCode: asText(row.materialCode),
      make: asText(row.make),
      description: asText(row.description),
      uom: asText(row.uom?.symbol),
      packaging: asText(row.packaging?.name),
      msl: asText(row.msl),
      rohsStatus: asText(row.rohsStatus),
      dateCodeMaxAgeMonths: asOptionalNumber(row.dateCodeMaxAgeMonths),
      minShelfLifeRemainingPct: asOptionalNumber(row.minShelfLifeRemainingPct),
      cocRequired: row.cocRequired === true,
      costGroup: asText(row.costGroup),
      taxCode: asText(row.taxCode),
    };
  });
};

// --- The terms block --------------------------------------------------------

/**
 * The lines under the table, one array per printed row. Only what has HAPPENED is printed: an
 * acceptance line on a PO nobody has answered would be a blank waiting to be read as a signature.
 *
 * No delivery-terms line — it was the ship-to address flattened onto one row, and the Ship To
 * block above already prints it in full.
 */
const documentTerms = (agreement: PoPiAgreement, isPi: boolean): PoPiDocumentTerm[][] => {
  const terms: PoPiDocumentTerm[][] = [];
  const add = (...pairs: Array<[string, string | null | undefined]>) => {
    const line = pairs
      .filter((pair): pair is [string, string] => Boolean(pair[1]))
      .map(([label, value]) => ({ label, value }));
    if (line.length > 0) terms.push(line);
  };

  /*
   * The two delivery dates: what the buyer asked for, and what the vendor committed to.
   *
   * Two rows rather than one, because they are two claims by two parties made at two different
   * moments — the buyer before the PO is generated, the vendor before the PI. A PI that printed
   * the buyer's own date back would read as an acceptance of it without being one.
   *
   * Per agreement, so they print once here rather than as a column repeating one value down
   * every row of the table.
   */
  // Through `formatDate` like every other date on the sheet — see the note there.
  add(['Required Delivery Date', formatDate(agreement.requiredDeliveryDate)]);
  /*
   * The vendor's committed date prints on the PI only, never on the PO.
   *
   * Not for symmetry — because of WHEN each document is frozen. The PO is the paper raised at
   * PO-issue, and the commitment did not exist yet; a PO re-downloaded after the PI was issued
   * would otherwise show a date that was never on the document the buyer signed. The PI is
   * raised afterwards, so both dates existed by then and both belong on it: a buyer reading the
   * PI can see what they asked for and what they are being promised without opening the PO.
   */
  if (isPi) add(['Committed Delivery Date', formatDate(agreement.committedDeliveryDate)]);

  /*
   * `Buyer Tax ID` and `Required Documents` used to print here and no longer do.
   *
   * The tax id moved into the Bill To block, under the name and address it identifies — see
   * `poPiBillingSnapshot`. `Required Documents` was a constant nothing could set, identical on
   * every sheet, so it said nothing; a buyer who needs specific documents states that in the
   * terms & conditions already attached to the paper.
   */
  add([
    'Status',
    PO_PI_DOCUMENT_STATUS_LABELS[agreement.status] ?? (agreement.status as string),
  ]);
  add(['Rejection Note', agreement.poRejectionNote ?? agreement.piRejectionNote]);

  return terms;
};

// --- The document -----------------------------------------------------------

/**
 * One agreement as the printed purchase order or proforma invoice.
 *
 * The quote is passed separately rather than read off `agreement.quote` so the caller decides
 * what the paper states: the document service reads the quote LIVE through the same resolver the
 * detail endpoint uses, and a PDF frozen after acceptance is rendered from the quote as it was.
 */
export const buildPoPiDocument = (
  agreement: PoPiAgreement,
  quote: AcceptedQuoteView | null,
  context: PoPiDocumentContext = {},
): PoPiDocument => {
  const kind = context.kind ?? 'po';
  const isPi = kind === 'pi';
  const built = { lines: documentLines(quote?.costBreakdown ?? null) };
  /*
   * What these rows are, in a word. Said by the project that raised the document rather than
   * sniffed from the rows, because no row property distinguishes them: an `other` BOM line
   * carries no make, no MSL and no part code, exactly like a service line.
   *
   * A caller that states no project type gets the neutral 'Line' rather than a claim about a
   * basket it cannot vouch for.
   */
  const lineNoun = poPiLineNoun(context.projectType, context.bomType);
  /*
   * Two things the PO carries and the PI does not, for the same reason: whose paper it is.
   *
   * The handling and compliance fields are the buyer's instruction to the seller, so the
   * seller's own invoice does not repeat them back: how old a date code may be, how much shelf
   * life must remain, whether a certificate is demanded, and the MSL and RoHS the part is
   * expected to carry. `materialCode` is the buyer's internal code — ordinary on a purchase
   * order, which the buyer issues and by which the seller references the line, but not the
   * seller's to state on an invoice they raise.
   *
   * Nulling them here rather than branching in the renderer is what lets the sheet decide its
   * own columns: a PI simply has no line carrying any of these, so the columns do not appear.
   *
   * Both still reach BOTH parties on screen: the agreement view is shared, and a vendor asked
   * to print the buyer's code on the box has to be able to see it.
   */
  const lines = isPi
    ? built.lines.map((line) => ({
        ...line,
        materialCode: null,
        msl: null,
        rohsStatus: null,
        dateCodeMaxAgeMonths: null,
        minShelfLifeRemainingPct: null,
        cocRequired: false,
      }))
    : built.lines;
  /*
   * Quantity totalled PER UNIT, in the order the units first appear on the sheet.
   *
   * One unit reads exactly as it always did — `1,700 pcs` — which is every sheet but the odd
   * one. A BOM that carries wire beside resistors reads `1,700 pcs · 20 m`, where a single
   * summed figure would have added metres into pieces and labelled the result `pcs`.
   *
   * Lines with no recorded unit get their own bucket rather than joining the largest one. The
   * alternative is the `pcs` fallback this document just stopped making: folding 150 unknown
   * items into the pieces total states `1,850 pcs` when some of them may have been metres, and
   * hides the uncertainty inside a bigger number instead of showing where it is.
   */
  const quantityByUnit = new Map<string | null, number>();
  for (const line of lines) {
    quantityByUnit.set(line.uom, (quantityByUnit.get(line.uom) ?? 0) + line.quantity);
  }

  return {
    id: agreement.id,
    kind,
    title: isPi ? PO_PI_DOCUMENT_COPY.piTitle : PO_PI_DOCUMENT_COPY.title,
    numberLabel: isPi
      ? PO_PI_DOCUMENT_COPY.piNumberLabel
      : PO_PI_DOCUMENT_COPY.numberLabel,
    reference: isPi ? poPiInvoiceReference(agreement) : poPiReference(agreement),
    buyerName: agreement.customerOrg.name,
    supplierName: agreement.vendorOrg.name,
    projectName: context.projectName?.trim() || null,
    currency: quote?.currency ?? null,
    lines,
    lineSummary: PO_PI_DOCUMENT_COPY.lineCount(lines.length, lineNoun),
    /*
     * Summed only when every line is counted in the SAME unit.
     *
     * The rule used to be "is this component sourcing", printing the literal 'pcs' — which was
     * safe only while the document ignored the offer's own unit. It does not now, and a BOM
     * legitimately carries wire in metres beside resistors in pieces: adding those into one
     * figure and labelling it 'pcs' states a quantity nobody ordered.
     *
     * A mixed basket prints no total quantity rather than a wrong one. The money still adds up,
     * because money is money whatever it was counted in.
     */
    quantitySummary:
      quantityByUnit.size === 0
        ? null
        : [...quantityByUnit]
            .map(([unit, qty]) => `${qty} ${unit ?? PO_PI_DOCUMENT_COPY.unitNotStated}`)
            .join(' · '),
    subtotal: quote?.subtotalAmount ?? null,
    // By SUBTRACTION, never recomputed from a rate: both numbers arrive already rounded — and
    // rounded per line, in the order checkout rounds in — so a recomputed tax would occasionally
    // disagree with the total printed beside it.
    tax: quote ? quote.totalAmount - quote.subtotalAmount : null,
    // No rate on the breakdown: fabrication's is on the offer and sourcing's is per line, and a
    // BOM legitimately spans tariff headings, so there is no single rate the paper could state.
    taxLabel: PO_PI_DOCUMENT_COPY.taxLabel(null),
    total: quote?.totalAmount ?? null,
    // The grand total, not the subtotal: the words have to state what is actually payable.
    totalInWords:
      quote === null ? null : amountInWords(quote.totalAmount, quote.currency),
    billTo: poPiBillingSnapshot(agreement.billingSnapshot),
    shipTo: poPiShippingSnapshot(agreement.shippingSnapshot),
    // Same row shape as the buyer's billing profile, so the same narrower reads it.
    seller: isPi ? poPiBillingSnapshot(agreement.sellerBillingSnapshot) : null,
    terms: documentTerms(agreement, isPi),
    // Each paper prints its issuer's terms: the buyer's on the PO, the seller's on the PI.
    termsAndConditions: poPiTermsSnapshot(
      isPi ? agreement.sellerTermsSnapshot : agreement.buyerTermsSnapshot,
    ),
  };
};
