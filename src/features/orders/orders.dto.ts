import type {
  AddressRow,
  DeliveryChallanRow,
  OrderInstallmentRow,
} from '../../db/schema/index.js';
import type {
  OrderDetailHeaderRow,
  OrderLineFulfilmentRow,
  OrderShipmentRow,
  OrderSummaryRow,
  ShipmentDetailRow,
  ShipmentEventDetailRow,
  ShipmentItemDetailRow,
} from './orders.repository.js';
import type {
  AddressSnapshot,
  DeliveryChallanDto,
  OrderFulfilmentDetail,
  OrderInstallmentView,
  OrderLineFulfilment,
  OrderPaymentView,
  OrderSummary,
  ShipmentDetail,
  ShipmentEvent,
  ShipmentItem,
  ShipmentSummary,
} from './orders.schema.js';

/**
 * Pure row -> response mappers for the order reads. Because the return type is the `z.infer<>`
 * DTO, a schema change fails to compile here until the mapper is updated — the response cannot
 * silently drift from what the docs publish.
 */

/**
 * One order list row. The repository returns the join flat (that is what a SELECT gives); the
 * nesting into `buyerOrg` / `sellerOrg` / `shipments` happens here, so the shape the client sees
 * is decided in one place rather than in a query.
 */
/**
 * A challan row -> its response shape.
 *
 * `challanDate` is a DATE column and stays a plain `2026-09-23`: the document belongs to a day,
 * not to a moment, and rendering it as an instant would shift it across a timezone.
 */
export const toChallanDto = (row: DeliveryChallanRow): DeliveryChallanDto => ({
  id: row.id,
  shipmentId: row.shipmentId,
  challanNumber: row.challanNumber,
  challanDate: row.challanDate,
  purpose: row.purpose,
  notes: row.notes,
  documentGeneratedAt: row.documentGeneratedAt?.toISOString() ?? null,
  issuedAt: row.issuedAt.toISOString(),
  cancelledAt: row.cancelledAt?.toISOString() ?? null,
  cancelReason: row.cancelReason,
});

export const toOrderSummary = (row: OrderSummaryRow): OrderSummary => ({
  id: row.id,
  orderNumber: row.orderNumber,
  poNumber: row.poNumber,
  project: {
    id: row.projectId,
    name: row.projectName,
    type: row.projectType,
    bomType: row.projectBomType,
  },
  buyerOrg: { id: row.buyerOrgId, name: row.buyerOrgName },
  sellerOrg: { id: row.sellerOrgId, name: row.sellerOrgName },
  side: row.side,
  status: row.status,
  paymentStatus: row.paymentStatus,
  fulfilmentStatus: row.fulfilmentStatus,
  currency: row.currency,
  totalAmount: row.totalAmount,
  amountPaid: row.amountPaid,
  lineCount: row.lineCount,
  shipments: {
    total: row.shipmentsTotal,
    inTransit: row.shipmentsInTransit,
    delivered: row.shipmentsDelivered,
    received: row.shipmentsReceived,
  },
  createdAt: row.createdAt.toISOString(),
});

/**
 * A frozen address snapshot, renamed onto the published shape. Used for the order's
 * `defaultShipTo` / `defaultShipFrom` and for a consignment's `shipFrom` / `shipTo` — one shape,
 * one mapper. `defaultShipFrom` is a live `addresses` row rather than a snapshot, but a snapshot
 * IS a verbatim copy of such a row, so the same keys map.
 *
 * What is stored is an `addresses` row copied verbatim, so its keys are the COLUMN names —
 * `contact_name`, `company_name`, `postal_code`, `contact_phone` — not the API's `name`,
 * `company`, `pincode`, `phone`. Renaming here rather than in SQL keeps the wire contract a
 * decision of the DTO layer.
 *
 * Lenient by design: anything unrecognised becomes null, and a snapshot that is not an object at
 * all becomes `null` entirely. One odd row must not fail the whole read.
 */
export const toAddressSnapshot = (snapshot: unknown): AddressSnapshot | null => {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null;

  const raw = snapshot as Record<string, unknown>;
  const str = (key: string): string | null =>
    typeof raw[key] === 'string' && raw[key] !== '' ? (raw[key] as string) : null;

  return {
    name: str('contactName'),
    company: str('companyName'),
    line1: str('line1'),
    line2: str('line2'),
    city: str('city'),
    state: str('state'),
    stateCode: str('stateCode'),
    pincode: str('postalCode'),
    country: str('country'),
    phone: str('contactPhone'),
  };
};

/**
 * What is still free to allocate on a line: `orderedQty − cancelledQty − allocatedQty`.
 *
 * Exported because two places need the same answer — the response field below, and the service
 * deciding whether the vendor may still create a shipment. A second copy of this subtraction is
 * how a screen ends up offering a button the write path refuses.
 *
 * Not clamped at zero: §5.7 guarantees it cannot go negative, so a negative value is a real
 * invariant breach worth surfacing rather than hiding.
 */
export const remainingQtyOf = (row: OrderLineFulfilmentRow): number =>
  row.orderedQty - row.cancelledQty - row.allocatedQty;

/** One order line. `remainingQty` is arithmetic over three fields already present, so it is
 *  computed here — where the contract defines it — rather than as a sixth SQL aggregate. */
export const toOrderLineFulfilment = (
  row: OrderLineFulfilmentRow,
): OrderLineFulfilment => ({
  orderItemId: row.orderItemId,
  name: row.name,
  description: row.description,
  uom: row.uom,
  packaging: row.packaging,
  unitAmount: row.unitAmount,
  orderedQty: row.orderedQty,
  cancelledQty: row.cancelledQty,
  allocatedQty: row.allocatedQty,
  dispatchedQty: row.dispatchedQty,
  deliveredQty: row.deliveredQty,
  acceptedQty: row.acceptedQty,
  rejectedQty: row.rejectedQty,
  remainingQty: remainingQtyOf(row),
});

export const toOrderInstallmentView = (
  row: OrderInstallmentRow,
): OrderInstallmentView => ({
  id: row.id,
  sequence: row.sequence,
  label: row.label,
  amount: row.amount,
  status: row.status,
  // A `date` column: already 'YYYY-MM-DD', with no time to render.
  dueDate: row.dueDate,
});

/** One consignment, with the order-level constants stamped on — see `OrderShipmentRow` for why
 *  they are not re-joined per shipment. */
export const toOrderShipmentSummary = (
  row: OrderShipmentRow,
  order: {
    id: string;
    orderNumber: string;
    currency: string;
    buyerOrg: { id: string; name: string };
    sellerOrg: { id: string; name: string };
  },
): ShipmentSummary => ({
  id: row.id,
  shipmentNumber: row.shipmentNumber,
  orderId: order.id,
  orderNumber: order.orderNumber,
  projectId: row.projectId,
  buyerOrg: order.buyerOrg,
  sellerOrg: order.sellerOrg,
  status: row.status,
  trackingStatus: row.trackingStatus,
  carrier: row.carrier,
  trackingNumber: row.trackingNumber,
  trackingUrl: row.trackingUrl,
  itemCount: row.itemCount,
  totalQty: row.totalQty,
  value: row.value,
  currency: order.currency,
  expectedDeliveryAt: row.expectedDeliveryAt?.toISOString() ?? null,
  dispatchedAt: row.dispatchedAt?.toISOString() ?? null,
  deliveredAt: row.deliveredAt?.toISOString() ?? null,
  receivedAt: row.receivedAt?.toISOString() ?? null,
  // Named field by field rather than spread. The repository's row carries `shipmentId` as well —
  // it is the key of the Map the events are grouped by — and spreading leaked that key into the
  // response, which the contract does not have. TypeScript could not catch it: the row is
  // structurally wider than the type it is annotated with, and response schemas are not validated
  // at runtime. Only dumping the real JSON found it.
  lastEvent: row.lastEvent
    ? {
        code: row.lastEvent.code,
        description: row.lastEvent.description,
        location: row.lastEvent.location,
        occurredAt: row.lastEvent.occurredAt.toISOString(),
      }
    : null,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

/**
 * The whole order detail document (docs/29 C2).
 *
 * The summary half is built by calling `toOrderSummary` with counts derived from the arrays this
 * function already holds — one definition of the summary shape, so C1's counts and C2's lists can
 * never disagree.
 *
 * `value` is summed from the LINES rather than queried. Σ (quantity × unit_amount) over shipment
 * items and Σ (lineQty × line.unitAmount) over lines are the same number — a shipment item's unit
 * amount IS its order line's frozen one — so deriving it here makes it true by construction. A
 * client that adds up the lines cannot get a different answer than the total we send.
 */
export const toOrderFulfilmentDetail = (parts: {
  header: OrderDetailHeaderRow;
  lines: OrderLineFulfilmentRow[];
  shipments: OrderShipmentRow[];
  installments: OrderInstallmentRow[];
  defaultShipFrom: AddressRow | undefined;
  allowedActions: OrderFulfilmentDetail['allowedActions'];
}): OrderFulfilmentDetail => {
  const { header, lines, shipments, installments, defaultShipFrom, allowedActions } =
    parts;

  const summary = toOrderSummary({
    ...header,
    lineCount: lines.length,
    // Same rule as C1: a cancelled consignment released its allocation and is not in flight.
    shipmentsTotal: shipments.filter((s) => s.status !== 'cancelled').length,
    shipmentsInTransit: shipments.filter((s) => s.status === 'dispatched').length,
    shipmentsDelivered: shipments.filter((s) => s.status === 'delivered').length,
    shipmentsReceived: shipments.filter((s) => s.status === 'received').length,
  });

  const order = {
    id: summary.id,
    orderNumber: summary.orderNumber,
    currency: summary.currency,
    buyerOrg: summary.buyerOrg,
    sellerOrg: summary.sellerOrg,
  };

  const valueOf = (qty: (line: OrderLineFulfilmentRow) => number): number =>
    lines.reduce((total, line) => total + qty(line) * line.unitAmount, 0);

  return {
    ...summary,
    defaultShipTo: toAddressSnapshot(header.shippingSnapshot),
    defaultShipFrom: toAddressSnapshot(defaultShipFrom),
    releaseRule: header.releaseRule,
    value: {
      dispatched: valueOf((l) => l.dispatchedQty),
      delivered: valueOf((l) => l.deliveredQty),
      accepted: valueOf((l) => l.acceptedQty),
      rejected: valueOf((l) => l.rejectedQty),
    },
    lines: lines.map(toOrderLineFulfilment),
    shipmentList: shipments.map((row) => toOrderShipmentSummary(row, order)),
    installments: installments.map(toOrderInstallmentView),
    // Decided by the service, which knows which side is asking and whether anything is left to
    // allocate — see `orderActions`.
    allowedActions,
  };
};

export const toShipmentItem = (row: ShipmentItemDetailRow): ShipmentItem => ({
  id: row.id,
  orderItemId: row.orderItemId,
  name: row.name,
  uom: row.uom,
  quantity: row.quantity,
  unitAmount: row.unitAmount,
  value: row.quantity * row.unitAmount,
  shippedMpnOrName: row.shippedMpnOrName,
  manufacturer: row.manufacturer,
  dateCode: row.dateCode,
  lotNumber: row.lotNumber,
  supplierPartNumber: row.supplierPartNumber,
  manufacturerLotCode: row.manufacturerLotCode,
  countryOfOrigin: row.countryOfOrigin,
  packaging: row.packaging,
  // Left null rather than zeroed: "not yet inspected" is not "nothing accepted" (C7).
  receivedQty: row.receivedQty,
  acceptedQty: row.acceptedQty,
  rejectedQty: row.rejectedQty,
  rejectionReason: row.rejectionReason,
});

export const toShipmentEvent = (row: ShipmentEventDetailRow): ShipmentEvent => ({
  id: row.id,
  code: row.code,
  source: row.source,
  description: row.description,
  location: row.location,
  occurredAt: row.occurredAt.toISOString(),
  createdAt: row.createdAt.toISOString(),
  // Null for carrier and system events — the absence of an actor is the fact, not missing data.
  actor: row.actorMembershipId
    ? { membershipId: row.actorMembershipId, name: row.actorName }
    : null,
});

/**
 * The packing list, as stored. jsonb with no `$type<>`, so nothing guarantees its shape — parsed
 * leniently for the same reason the address is.
 */
const toPackages = (raw: unknown): ShipmentDetail['packages'] => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const p = raw as Record<string, unknown>;
  const num = (v: unknown): number | null => (typeof v === 'number' ? v : null);
  const boxes = Array.isArray(p.boxes) ? p.boxes : [];
  return {
    count: num(p.count) === null ? null : Math.trunc(num(p.count) as number),
    totalWeightKg: num(p.totalWeightKg),
    boxes: boxes.map((b) => {
      const box = (b ?? {}) as Record<string, unknown>;
      return {
        lengthCm: num(box.lengthCm),
        widthCm: num(box.widthCm),
        heightCm: num(box.heightCm),
        weightKg: num(box.weightKg),
      };
    }),
  };
};

/**
 * One consignment in full (docs/29 C5).
 *
 * `itemCount`, `totalQty` and `value` are counted from the items already fetched, and `lastEvent`
 * is simply the newest event — the timeline is ordered, so it is `events[0]`. Neither needs its
 * own query, and deriving them here means the summary a client adds up cannot disagree with the
 * totals we send.
 */
export const toShipmentDetail = (parts: {
  header: ShipmentDetailRow;
  items: ShipmentItemDetailRow[];
  events: ShipmentEventDetailRow[];
  // Already shaped by the documents service, which is where the presigned urls are minted.
  documents: ShipmentDetail['documents'];
  orderPayment: OrderPaymentView;
  allowedActions: ShipmentDetail['allowedActions'];
}): ShipmentDetail => {
  const { header, items, events, documents, orderPayment, allowedActions } = parts;
  const newest = events[0];

  return {
    id: header.id,
    shipmentNumber: header.shipmentNumber,
    orderId: header.orderId,
    orderNumber: header.orderNumber,
    projectId: header.projectId,
    project: {
      id: header.projectId,
      type: header.projectType,
      bomType: header.projectBomType,
    },
    buyerOrg: { id: header.buyerOrgId, name: header.buyerOrgName },
    sellerOrg: { id: header.sellerOrgId, name: header.sellerOrgName },
    status: header.status,
    trackingStatus: header.trackingStatus,
    carrier: header.carrier,
    trackingNumber: header.trackingNumber,
    trackingUrl: header.trackingUrl,
    itemCount: items.length,
    totalQty: items.reduce((total, item) => total + item.quantity, 0),
    value: items.reduce((total, item) => total + item.quantity * item.unitAmount, 0),
    currency: header.currency,
    expectedDeliveryAt: header.expectedDeliveryAt?.toISOString() ?? null,
    dispatchedAt: header.dispatchedAt?.toISOString() ?? null,
    deliveredAt: header.deliveredAt?.toISOString() ?? null,
    receivedAt: header.receivedAt?.toISOString() ?? null,
    lastEvent: newest
      ? {
          code: newest.code,
          description: newest.description,
          location: newest.location,
          occurredAt: newest.occurredAt.toISOString(),
        }
      : null,
    createdAt: header.createdAt.toISOString(),
    updatedAt: header.updatedAt.toISOString(),
    shipFrom: toAddressSnapshot(header.shipFromSnapshot),
    shipTo: toAddressSnapshot(header.shipToSnapshot),
    // The number is what matters; the validity window may not be recorded for every consignment.
    eWayBill: header.eWayBillNumber
      ? {
          number: header.eWayBillNumber,
          validUntil: header.eWayBillValidUntil?.toISOString() ?? null,
        }
      : null,
    challanNumber: header.challanNumber,
    vehicleNumber: header.vehicleNumber,
    challanDate: header.challanDate?.toISOString() ?? null,
    packages: toPackages(header.packages),
    readyAt: header.readyAt?.toISOString() ?? null,
    lastTrackedAt: header.lastTrackedAt?.toISOString() ?? null,
    items: items.map(toShipmentItem),
    events: events.map(toShipmentEvent),
    sellerBilling: header.sellerBilling,
    placeOfSupply: header.placeOfSupply,
    documents,
    orderPayment,
    allowedActions,
  };
};
