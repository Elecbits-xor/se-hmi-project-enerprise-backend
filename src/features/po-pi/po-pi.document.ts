import type { PoPiStatus } from '../../shared/constants/constants.js';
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

/** A handling field under a component line. A null value prints as a blank rule to fill in. */
export type PoPiDocumentHandling = { label: string; value: string | null };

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
  material: string;
  /** The MPN for a component; the humanised cost type for an assembly or box build row. */
  partNumber: string | null;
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
  quantity: number;
  uom: string;
  packaging: string | null;
  unitPrice: number;
  amount: number;
  /** Empty for every non-component row, and for every row on a PI. */
  handling: PoPiDocumentHandling[];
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
  billTo: PoPiPartyLines | null;
  shipTo: PoPiPartyLines | null;
  /** PI only: the vendor's billing profile as the PI froze it. Always null on a PO. */
  seller: PoPiPartyLines | null;
  /** The payment and status lines under the table — not the terms & conditions below. */
  terms: PoPiDocumentTerm[][];
  /** Its own page at the end. Null on an agreement issued before terms existed. */
  termsAndConditions: PoPiTermsAndConditions | null;
};

export type PoPiDocumentContext = {
  projectName?: string | null;
  /** Defaults to 'po'. */
  kind?: PoPiDocumentKind;
};

/**
 * A component-sourcing row of `costBreakdown`. Every kind sends the same five fields; sourcing
 * adds the four a buyer checks before signing for a basket of parts. The whole breakdown arrives
 * `unknown` (it differs per kind), so this is what a row is NARROWED to, never what it is trusted
 * to be — see `documentLines`.
 */
type CostLine = {
  unitType?: unknown;
  label?: unknown;
  quantity?: unknown;
  unitCost?: unknown;
  packaging?: { name?: unknown } | null;
  msl?: unknown;
  rohsStatus?: unknown;
  materialCode?: unknown;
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
  handlingTitle: 'Material Handling Requirements',
  termsTitle: 'Terms & Conditions',
  termsEffective: (date: string): string => `Effective ${date}`,
  /** Ties the terms page back to the document it belongs to once the pages are apart. */
  termsAttached: (title: string, reference: string): string =>
    `Attached to ${title} ${reference}`,
  requiredDocuments: 'Invoice , Delivery Challan',
  componentMaterial: 'Component',
  componentUom: 'pcs',
  serviceUom: 'ea',
  lineCount: (count: number, isComponents: boolean): string =>
    isComponents
      ? `${count} Component Type${count === 1 ? '' : 's'}`
      : `${count} Line${count === 1 ? '' : 's'}`,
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
const formatDate = (iso: string | null | undefined): string => {
  if (!iso) return EMPTY_VALUE;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return EMPTY_VALUE;
  return date.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  });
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

/** `assembly_smt` → `Assembly smt`. The slug is free text the quote owns, so it is only tidied. */
const humaniseUnitType = (unitType: string): string => {
  const words = unitType.replace(/[_-]+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : unitType;
};

/**
 * The handling fields under a component line.
 *
 * MSL is the SELLER's claim falling back to the catalogue's classification, and RoHS is the
 * catalogue part's. A part that never resolved to a catalogue entry gets blanks rather than a
 * guess — on a document both sides sign, an absent fact must read as absent.
 *
 * ── No ESD line ──
 *
 * There was one, always null, printed as a blank rule for the handler to write on. That made
 * sense while the paper was something you printed; it is generated and downloaded now, so the
 * rule was a label with nothing after it on every line of every PO.
 *
 * Nothing can fill it either. The catalogue carries no ESD field beside `msl` and
 * `rohsStatus`; the only ESD data in the system is `materials.is_esd_sensitive`, which is the
 * BUYER's own put-away rule — checked against `zones.is_esd_protected` when storing stock —
 * and printing that on a purchase order would read as a packing instruction the seller never
 * agreed to. If the paper is ever to carry one, it belongs on the catalogue part next to the
 * other two, where it describes the component rather than one buyer's warehouse.
 */
const componentHandling = (line: CostLine): PoPiDocumentHandling[] => [
  { label: 'MSL', value: asText(line.msl) },
  { label: 'RoHS', value: asText(line.rohsStatus) },
];

/**
 * The line table.
 *
 * Every kind sends the same five-field rows — fabrication included, whose keyed cost object was
 * retired under MCMA because it printed the seller's cost on a document both sides read.
 * Sourcing's rows are told apart by `unitType: 'component'`, which only it sends.
 *
 * `costBreakdown` is `unknown` on the agreement, so anything that is not an array prints no lines
 * rather than guessing, and each row's fields are narrowed individually: a malformed row must not
 * put `NaN` on a purchase order.
 */
const documentLines = (
  costBreakdown: unknown,
): { lines: PoPiDocumentLine[]; isComponents: boolean } => {
  if (!Array.isArray(costBreakdown)) return { lines: [], isComponents: false };

  const rows = costBreakdown as CostLine[];
  const isComponents =
    rows.length > 0 && rows.every((row) => row.unitType === 'component');

  return {
    isComponents,
    lines: rows.map((row) => {
      const quantity = asNumber(row.quantity);
      const unitPrice = asNumber(row.unitCost);
      const shared = { quantity, unitPrice, amount: quantity * unitPrice };

      if (row.unitType === 'component') {
        return {
          ...shared,
          material: PO_PI_DOCUMENT_COPY.componentMaterial,
          partNumber: asText(row.label),
          materialCode: asText(row.materialCode),
          uom: PO_PI_DOCUMENT_COPY.componentUom,
          packaging: asText(row.packaging?.name),
          handling: componentHandling(row),
        };
      }

      const unitType = asText(row.unitType);
      return {
        ...shared,
        material: asText(row.label) ?? EMPTY_VALUE,
        partNumber: unitType ? humaniseUnitType(unitType) : null,
        materialCode: null,
        uom: PO_PI_DOCUMENT_COPY.serviceUom,
        packaging: null,
        handling: [],
      };
    }),
  };
};

// --- The terms block --------------------------------------------------------

/**
 * The lines under the table, one array per printed row. Only what has HAPPENED is printed: an
 * acceptance line on a PO nobody has answered would be a blank waiting to be read as a signature.
 *
 * No delivery-terms line — it was the ship-to address flattened onto one row, and the Ship To
 * block above already prints it in full.
 */
const documentTerms = (agreement: PoPiAgreement): PoPiDocumentTerm[][] => {
  const terms: PoPiDocumentTerm[][] = [];
  const add = (...pairs: Array<[string, string | null | undefined]>) => {
    const line = pairs
      .filter((pair): pair is [string, string] => Boolean(pair[1]))
      .map(([label, value]) => ({ label, value }));
    if (line.length > 0) terms.push(line);
  };

  /*
   * The buyer's tax id, read off the billing profile the PO froze at issue.
   *
   * It used to come from flat `buyerTaxId` / `buyerTaxIdType` columns on the agreement. Those
   * went when the whole billing profile started being snapshotted instead — the same values,
   * from one source, which is what a reprint needs: a PO pulled up a year later has to show the
   * GSTIN that was on it, not the one the org carries today.
   */
  const billing = asRecord(agreement.billingSnapshot);
  add([
    'Buyer Tax ID',
    poPiTaxLine(asText(billing?.taxId) ?? null, asText(billing?.taxIdType) ?? null),
  ]);
  add(['Required Documents', PO_PI_DOCUMENT_COPY.requiredDocuments]);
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
  const built = documentLines(quote?.costBreakdown ?? null);
  const { isComponents } = built;
  /*
   * Two things the PO carries and the PI does not, for the same reason: whose paper it is.
   *
   * `handling` is the buyer's instruction to the seller, so the seller's own invoice does not
   * repeat it back. `materialCode` is the buyer's internal code for the part — ordinary on a
   * purchase order, which the buyer issues and by which the seller references the line, but not
   * the seller's to state on an invoice they raise.
   *
   * Both still reach BOTH parties on screen: the agreement view is shared, and a vendor asked
   * to print the buyer's code on the box has to be able to see it.
   */
  const lines = isPi
    ? built.lines.map((line) => ({ ...line, handling: [], materialCode: null }))
    : built.lines;
  const totalQuantity = lines.reduce((sum, line) => sum + line.quantity, 0);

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
    lineSummary: PO_PI_DOCUMENT_COPY.lineCount(lines.length, isComponents),
    // Only components share a unit; summing 'ea' rows against a 'lot' says nothing.
    quantitySummary: isComponents
      ? `${totalQuantity} ${PO_PI_DOCUMENT_COPY.componentUom}`
      : null,
    subtotal: quote?.subtotalAmount ?? null,
    // By SUBTRACTION, never recomputed from a rate: both numbers arrive already rounded — and
    // rounded per line, in the order checkout rounds in — so a recomputed tax would occasionally
    // disagree with the total printed beside it.
    tax: quote ? quote.totalAmount - quote.subtotalAmount : null,
    // No rate on the breakdown: fabrication's is on the offer and sourcing's is per line, and a
    // BOM legitimately spans tariff headings, so there is no single rate the paper could state.
    taxLabel: PO_PI_DOCUMENT_COPY.taxLabel(null),
    total: quote?.totalAmount ?? null,
    billTo: poPiBillingSnapshot(agreement.billingSnapshot),
    shipTo: poPiShippingSnapshot(agreement.shippingSnapshot),
    // Same row shape as the buyer's billing profile, so the same narrower reads it.
    seller: isPi ? poPiBillingSnapshot(agreement.sellerBillingSnapshot) : null,
    terms: documentTerms(agreement),
    // Each paper prints its issuer's terms: the buyer's on the PO, the seller's on the PI.
    termsAndConditions: poPiTermsSnapshot(
      isPi ? agreement.sellerTermsSnapshot : agreement.buyerTermsSnapshot,
    ),
  };
};
