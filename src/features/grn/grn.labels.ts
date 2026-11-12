import type { Grn, GrnLine } from './grn.types.js';

/**
 * What a goods-receiving label SAYS — one per carton (GRN line) — and how its fields are arranged
 * for the sticker it is printed on. The page itself is `grn.labels.html.ts`.
 *
 * Ported from the frontend's `grnLabel.constants.ts`, which drew the label in the browser and
 * screenshotted it: the same fields, in the same order, worked out by the same rules, so the
 * server-rendered sticker reads exactly as the on-screen preview does. Pure.
 */

const EMPTY = '-';

/** Bumped when the label's content or layout changes, so stored labels are rendered again. */
export const GRN_LABEL_TEMPLATE_VERSION = 2;

/** What a label needs from the receipt (inward) the GRN came from. */
export type GrnLabelInward = {
  arrivedAt: Date | null;
  lines: {
    id: string;
    materialCode?: string | null;
    dateCode: string | null;
    unit: string | null;
    remarks: string | null;
  }[];
};

export type GrnLabelFields = {
  grnNumber: string;
  // The number as a scanner returns it: punctuation stripped.
  compactGrnNumber: string;
  mpn: string;
  cpn: string;
  // The org's OWN code for the part — its IPN.
  materialCode: string;
  description: string;
  vendorName: string;
  supplierLot: string;
  manufacturerLot: string;
  dateCode: string;
  msl: string;
  rohsStatus: string;
  quantity: string;
  unit: string;
  packageType: string;
  storageLocation: string;
  receivedDate: string;
  expiryDate: string;
  receiver: string;
  remarks: string;
  // The GS1 element string the PDF417 encodes: the whole carton in one scan.
  trackingPayload: string;
};

/** The date parts of an instant on India's calendar, so 01:00 IST is not the previous day. */
const istParts = (iso: string | null | undefined) => {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return { year: value('year'), month: value('month'), day: value('day'), date };
};

/** "24-Oct-2026", the label's own short form. */
const labelDate = (iso: string | null | undefined): string => {
  const parts = istParts(iso);
  if (!parts) return EMPTY;
  const month = parts.date.toLocaleDateString('en-GB', {
    month: 'short',
    timeZone: 'Asia/Kolkata',
  });
  return `${parts.day}-${month}-${parts.year}`;
};

/** "261024", the GS1 (17) date form. */
const yymmdd = (iso: string | null | undefined): string | null => {
  const parts = istParts(iso);
  return parts ? `${parts.year.slice(2)}${parts.month}${parts.day}` : null;
};

/** A YYWW date code from a manufacturing date, for a line whose label carried none. */
const dateCodeFromManufacturing = (iso: string | null | undefined): string => {
  const parts = istParts(iso);
  if (!parts) return EMPTY;
  const year = Number(parts.year);
  const day = new Date(Date.UTC(year, Number(parts.month) - 1, Number(parts.day)));
  const jan1 = new Date(Date.UTC(year, 0, 1));
  const week = Math.ceil(
    ((day.getTime() - jan1.getTime()) / 86_400_000 + jan1.getUTCDay() + 1) / 7,
  );
  return `${parts.year.slice(2)}${String(week).padStart(2, '0')}`;
};

const unitOnLabel = (unit: string | null | undefined): string => {
  if (!unit || unit === 'pcs') return 'Nos';
  if (unit === 'panel') return 'Panels';
  return unit;
};

const compact = (documentNumber: string): string =>
  documentNumber.replace(/[^A-Za-z0-9]/g, '');

/**
 * The GS1 element string: (01) document, (10) lot, (30) quantity, (17) expiry — what a receiver
 * with a 2D imager books the carton in from, without typing a lot number off a sticker.
 */
const trackingPayloadOf = (grn: Grn, line: GrnLine): string => {
  const lot = (line.lotNumber ?? '').replace(/\s+/g, '');
  const qty = String(line.receivedQty).padStart(4, '0');
  const expiry = yymmdd(line.expiryDate) ?? yymmdd(grn.createdAt) ?? '';
  const parts = [`(01)${compact(grn.grnNumber)}`];
  if (lot) parts.push(`(10)${lot}`);
  parts.push(`(30)${qty}`);
  if (expiry) parts.push(`(17)${expiry}`);
  return parts.join('');
};

export const grnLabelFieldsOf = (
  grn: Grn,
  line: GrnLine,
  inward: GrnLabelInward | null,
): GrnLabelFields => {
  const inwardLine = inward?.lines.find((item) => item.id === line.inwardLineId) ?? null;
  return {
    grnNumber: grn.grnNumber,
    compactGrnNumber: compact(grn.grnNumber),
    mpn: line.mpn || EMPTY,
    cpn: line.cpn || EMPTY,
    materialCode: line.materialCode || inwardLine?.materialCode || EMPTY,
    description: line.description || EMPTY,
    vendorName: grn.vendorName || EMPTY,
    supplierLot: line.lotNumber || EMPTY,
    manufacturerLot: line.manufacturerLotCode || EMPTY,
    // What was read off the package's label first; derived from a manufacturing date only after.
    dateCode:
      line.dateCode ||
      inwardLine?.dateCode ||
      dateCodeFromManufacturing(line.manufacturingDate),
    msl: line.msl || EMPTY,
    rohsStatus: line.rohsStatus || EMPTY,
    quantity: line.receivedQty.toLocaleString('en-IN'),
    unit: unitOnLabel(inwardLine?.unit),
    packageType: line.packaging || EMPTY,
    // A received carton waits at incoming inspection until IQC releases it.
    storageLocation: 'IQC',
    receivedDate: labelDate(inward?.arrivedAt?.toISOString() ?? grn.createdAt),
    expiryDate: labelDate(line.expiryDate),
    // Whoever cut the document is who received the goods.
    receiver: grn.createdByName || EMPTY,
    // The receipt line's remark first (what the storekeeper typed for this part), the GRN's next.
    remarks: inwardLine?.remarks || grn.remarks || EMPTY,
    trackingPayload: trackingPayloadOf(grn, line),
  };
};

/**
 * The label's fields, in reading order. A list rather than fixed rows, because how many sit on a
 * row depends on the sticker's shape; adding a field is one entry here and it prints in every size.
 */
export const GRN_LABEL_ROWS: { label: string; key: keyof GrnLabelFields }[] = [
  { label: 'Internal Material Code (IPN)', key: 'materialCode' },
  { label: 'Quantity Received', key: 'quantity' },
  { label: 'Manufacturer Part No. (MPN)', key: 'mpn' },
  { label: 'Unit of Measure', key: 'unit' },
  { label: 'Customer Part No.', key: 'cpn' },
  { label: 'Package Type', key: 'packageType' },
  { label: 'Material Description', key: 'description' },
  { label: 'Storage Location', key: 'storageLocation' },
  { label: 'Supplier Name', key: 'vendorName' },
  { label: 'Received Date', key: 'receivedDate' },
  { label: 'Supplier Lot No.', key: 'supplierLot' },
  { label: 'Expiry Date / Shelf Life', key: 'expiryDate' },
  { label: 'Manufacturer Lot No.', key: 'manufacturerLot' },
  { label: 'Receiver', key: 'receiver' },
  { label: 'Date Code', key: 'dateCode' },
  { label: 'RoHS / REACH Status', key: 'rohsStatus' },
  { label: 'Moisture Sensitivity Level (MSL)', key: 'msl' },
  { label: 'Remarks', key: 'remarks' },
];

/** How one field is drawn: its label beside its value, or above it; and how many share a row. */
export type GrnLabelLayout = { pairsPerRow: number; isStacked: boolean };

// Rough drawn size of one field per arrangement, in arbitrary units: only the ratio matters.
const SIDE_BY_SIDE = { width: 380, height: 34 };
const STACKED = { width: 190, height: 56 };
// The title strip above the rows and the tracking-code strip below them, in the same units.
const HEADER_HEIGHT = 76;
const FOOTER_HEIGHT = 96;

/**
 * The arrangement whose shape is closest to the sticker's, so a square sticker is not two thirds
 * white: fewer pairs per row makes the label taller, stacking makes each field narrower.
 */
export const grnLabelLayoutFor = (widthIn: number, heightIn: number): GrnLabelLayout => {
  // A sticker can be fed sideways, so the target is whichever way round is closer.
  const target = Math.max(widthIn / heightIn, heightIn / widthIn);
  const candidates: GrnLabelLayout[] = [
    { pairsPerRow: 1, isStacked: false },
    { pairsPerRow: 2, isStacked: false },
    { pairsPerRow: 3, isStacked: false },
    { pairsPerRow: 2, isStacked: true },
    { pairsPerRow: 3, isStacked: true },
    { pairsPerRow: 4, isStacked: true },
  ];

  let best = candidates[1]!;
  let bestError = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const cell = candidate.isStacked ? STACKED : SIDE_BY_SIDE;
    const rows = Math.ceil(GRN_LABEL_ROWS.length / candidate.pairsPerRow);
    const aspect =
      (candidate.pairsPerRow * cell.width) /
      (rows * cell.height + HEADER_HEIGHT + FOOTER_HEIGHT);
    // A ratio, not a difference: twice too wide is the same mistake as half as wide.
    const error = Math.abs(Math.log(aspect / target));
    if (error < bestError) {
      best = candidate;
      bestError = error;
    }
  }
  return best;
};
