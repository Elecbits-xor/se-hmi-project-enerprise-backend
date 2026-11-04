import type { AddressSnapshot } from './orders.schema.js';
import { toAddressSnapshot } from './orders.dto.js';
import type { ShipmentDetailRow } from './orders.repository.js';

/**
 * What a shipping label SAYS, for ONE box of a consignment (docs/46). The sticker itself is
 * `orders.shipment.label.html.ts`. Pure — no I/O, no DI.
 *
 * Built once as LABEL/VALUE PAIRS and handed to a layout that decides only where to place them.
 * That split is the module's whole point, and it is a rule rather than a style: a label is a
 * legal and operational record, so two labels for the same consignment that differ in what they
 * SAY — because somebody chose a different sticker size — are two different claims about the same
 * goods, and a receiver comparing a box against a packing note cannot tell which is authoritative.
 *
 *   MAY differ by format: which zone a field sits in, where lines wrap, type size, zone order.
 *   MUST NOT: the field's label, its value character for character (including `(consignment)`
 *   on the weight and the dash in `DC-1182 - 02-11-2026`), and which fields appear at all.
 *
 * The first draft of the landscape layout broke all three of those, inside one sitting, each time
 * as a space saving. A renderer that formats values per layout will drift again, so it is not
 * given the chance: `facts` below is computed once and read by both layouts.
 */

/** Bumped when the label's content or layout changes, so stored labels are rendered again. */
export const SHIPPING_LABEL_TEMPLATE_VERSION = 1;

/**
 * The smallest stock this layout is drawn for: 4 inches on the short side, 6 on the long one.
 * Anything under it is REFUSED rather than shrunk, for two reasons — a code128 needs a minimum
 * module width or the sticker silently stops scanning, and every tier of this layout only fits
 * from 4x6 up. Larger stock gets the same arrangement with more room.
 */
export const SHIPPING_LABEL_MIN_IN = 4;
export const SHIPPING_LABEL_MIN_LONG_IN = 6;
export const SHIPPING_LABEL_DEFAULT_WIDTH_IN = 4;
export const SHIPPING_LABEL_DEFAULT_HEIGHT_IN = 6;

/**
 * Portrait or landscape, by which side is longer. The parameter sets the PHYSICAL size; this
 * decides the arrangement.
 *
 * GRN's `grnLabelLayoutFor` is deliberately NOT reused. It arranges a uniform grid of
 * field:value pairs and picks `pairsPerRow` from the aspect ratio, which is right for a receiving
 * sticker where every field has equal standing. A shipping label is hierarchical — the courier
 * reads SHIP TO, the scanner reads the barcode, everything else is secondary — so what varies
 * with size here is not how many pairs fit a row.
 */
export type ShippingLabelLayout = 'portrait' | 'landscape';

export const shippingLabelLayoutFor = (
  widthIn: number,
  heightIn: number,
): ShippingLabelLayout => (widthIn > heightIn ? 'landscape' : 'portrait');

/** One label/value pair, in the order it is read. */
export type ShippingLabelFact = { label: string; value: string };

export type ShippingLabelFields = {
  /** 1-based, so `Box 2 of 5` is `boxNumber: 2`. */
  boxNumber: number;
  boxCount: number;
  boxOfLine: string;
  shipmentNumber: string;
  /** What the code128 encodes: the shipment number with its punctuation stripped. */
  barcodePayload: string;
  shipTo: { name: string | null; lines: string[] };
  shipFrom: { name: string | null; lines: string[] };
  /**
   * The AWB, or null. NEVER a placeholder: a scanner cannot tell one from a real value, so it
   * would be read, logged and acted on. An absent AWB collapses its whole zone instead.
   */
  awb: string | null;
  /**
   * Promoted to its own line on an international label, null on a domestic one where the country
   * is part of the address block (docs/46 decision 6).
   */
  destinationCountry: string | null;
  /** Weight, boxes, order, challan, and the regulatory line. Drawn in this order, every size. */
  facts: ShippingLabelFact[];
};

/** `SHP/2026-27/0041` -> `SHP202627 0041`, minus anything a code128 would have to escape. */
const compact = (documentNumber: string): string =>
  documentNumber.replace(/[^A-Za-z0-9]/g, '');

/** `02-11-2026`, the label's short form. Dash-separated, and the dashes are part of the value. */
const labelDate = (value: Date | string | null): string | null => {
  if (!value) return null;
  const date = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const at = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${at('day')}-${at('month')}-${at('year')}`;
};

/** The address as a courier reads it, blank lines removed. */
const addressLines = (address: AddressSnapshot | null): string[] =>
  address
    ? [
        address.line1,
        address.line2,
        [address.city, address.state, address.pincode].filter(Boolean).join(', '),
        address.country,
        address.phone ? `${address.name ?? ''} - ${address.phone}`.trim() : address.name,
      ].filter((line): line is string => Boolean(line) && line !== '-')
    : [];

/** One line for the FROM block: who and where, without the full postal layout. */
const fromLines = (address: AddressSnapshot | null): string[] => {
  if (!address) return [];
  const where = [address.city, address.state, address.pincode].filter(Boolean).join(', ');
  return [where, address.phone].filter((line): line is string => Boolean(line));
};

/** The weight as it is printed. `12.4 kg (consignment)` — the qualifier is part of the value. */
const weightOnLabel = (totalWeightKg: string | null): string | null => {
  if (totalWeightKg === null) return null;
  const value = Number(totalWeightKg);
  if (!Number.isFinite(value)) return null;
  // Trailing zeros off: the column is numeric(12,3) and 12.400 is the same weight as 12.4.
  return `${String(Number(value.toFixed(3)))} kg (consignment)`;
};

/**
 * The facts tier, which is where the ONE branch between a domestic and an international label
 * lives (docs/46 decision 6: same arrangement, different facts).
 *
 * A domestic consignment carries an e-way bill, which an export does not have; an export carries
 * a commercial invoice reference, which a domestic consignment has no need of. A field with no
 * counterpart on the other branch is simply ABSENT, exactly as a missing carrier is today — never
 * printed blank, because a blank line on a courier label reads as a printing fault.
 */
const factsOf = (
  shipment: ShipmentDetailRow,
  commercialInvoiceRef: string | null,
): ShippingLabelFact[] => {
  const facts: ShippingLabelFact[] = [];
  const weight = weightOnLabel(shipment.totalWeightKg);
  if (weight) facts.push({ label: 'Weight', value: weight });
  facts.push({ label: 'Boxes', value: String(shipment.boxCount) });
  facts.push({ label: 'Order', value: shipment.orderNumber });

  if (shipment.challanNumber) {
    const on = labelDate(shipment.challanDate);
    facts.push({
      label: 'Challan',
      // The dash is a separator inside ONE value, not two fields: `DC-1182 - 02-11-2026`.
      value: on ? `${shipment.challanNumber} - ${on}` : shipment.challanNumber,
    });
  }

  // THE REGULATORY LINE, and the only place the two branches differ.
  if (shipment.shipmentType === 'international') {
    if (commercialInvoiceRef) {
      facts.push({ label: 'Invoice', value: commercialInvoiceRef });
    }
  } else if (shipment.eWayBillNumber) {
    facts.push({ label: 'E-way', value: shipment.eWayBillNumber });
  }

  if (shipment.carrier) facts.push({ label: 'Carrier', value: shipment.carrier });
  if (shipment.transportMode) {
    facts.push({ label: 'Mode', value: TRANSPORT_MODE_LABELS[shipment.transportMode] });
  }
  if (shipment.vehicleNumber) {
    facts.push({ label: 'Vehicle', value: shipment.vehicleNumber });
  }
  return facts;
};

/** Plain words for the e-way bill portal's modes, which are stored in its vocabulary. */
const TRANSPORT_MODE_LABELS: Record<
  NonNullable<ShipmentDetailRow['transportMode']>,
  string
> = {
  road: 'Road',
  rail: 'Rail',
  air: 'Air',
  sea: 'Sea',
  courier: 'Courier',
};

/**
 * One box's label.
 *
 * `boxNumber` is 1-based and the caller renders `1..boxCount`, which is the entire reason the
 * label is per box: the same sticker on all five boxes makes no box individually identifiable,
 * so one lost in transit is invisible until someone opens the rest and works out what is missing.
 *
 * It does NOT say what is inside this box. Nothing links `shipment_items` to a box, and inventing
 * an assignment would put a claim on a legal document that no data supports.
 */
export const shippingLabelFieldsOf = (
  shipment: ShipmentDetailRow,
  boxNumber: number,
  commercialInvoiceRef: string | null,
): ShippingLabelFields => {
  const shipTo = toAddressSnapshot(shipment.shipToSnapshot);
  const shipFrom = toAddressSnapshot(shipment.shipFromSnapshot);

  return {
    boxNumber,
    boxCount: shipment.boxCount,
    boxOfLine: `BOX ${boxNumber} OF ${shipment.boxCount}`,
    shipmentNumber: shipment.shipmentNumber,
    barcodePayload: compact(shipment.shipmentNumber),
    shipTo: {
      name: shipTo?.company || shipTo?.name || shipment.buyerOrgName,
      lines: addressLines(shipTo),
    },
    shipFrom: {
      name: shipFrom?.company || shipFrom?.name || shipment.sellerOrgName,
      lines: fromLines(shipFrom),
    },
    awb: shipment.trackingNumber,
    destinationCountry:
      shipment.shipmentType === 'international' ? (shipTo?.country ?? null) : null,
    facts: factsOf(shipment, commercialInvoiceRef),
  };
};

/** `SHP-2026-27-0041-labels.pdf` — one file for the whole set, never one per box. */
export const shippingLabelFilename = (shipmentNumber: string): string =>
  `${shipmentNumber.replace(/[^\w.-]+/g, '-')}-labels.pdf`;
