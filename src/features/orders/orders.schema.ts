import {
  DELIVERY_CHALLAN_PURPOSES,
  INSTALLMENT_STATUSES,
  ORDER_FULFILMENT_STATUSES,
  ORDER_PAYMENT_STATUSES,
  ORDER_RELEASE_RULES,
  BOM_TYPES,
  ORDER_STATUSES,
  PROJECT_TYPES,
  SHIPMENT_DOCUMENT_KINDS,
  SHIPMENT_TRANSPORT_MODES,
  SHIPMENT_TYPES,
  SHIPMENT_DOCUMENT_SOURCES,
  SHIPMENT_EVENT_SOURCES,
  SHIPMENT_STATUSES,
  SHIPMENT_TRACKING_STATUSES,
  UPLOADABLE_SHIPMENT_DOCUMENT_KINDS,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';

/**
 * Request + response schemas for the customer's order reads (docs/29 C1, C2).
 *
 * Both request and response are Zod so the generated docs and the TS types cannot drift from
 * what the code actually returns.
 */

// The paging envelope every list in this codebase returns.
const paginationShape = {
  total: z.number().int(), // total matching the filter, across all pages
  limit: z.number().int(),
  offset: z.number().int(),
};

/**
 * Query for the order list (C1).
 *
 * The three status filters are the three AXES an order now has (docs/28 §3.1) and they are
 * independent: `status` is the agreement, `paymentStatus` the money, `fulfilmentStatus` the
 * goods. "Paid but nothing shipped" is `paymentStatus=paid&fulfilmentStatus=unfulfilled`, which
 * the single pre-split enum could not express at all.
 *
 * `projectId` is why there is no separate "orders on this project" endpoint — it is this list
 * with a filter. `search` is a case-insensitive substring over the order number.
 *
 * `limit`/`offset` arrive as strings, so they are coerced and bounded: a caller cannot ask for
 * everything at once.
 */
export const listOrdersQuerySchema = z.object({
  status: z.enum(ORDER_STATUSES).optional(),
  paymentStatus: z.enum(ORDER_PAYMENT_STATUSES).optional(),
  fulfilmentStatus: z.enum(ORDER_FULFILMENT_STATUSES).optional(),
  projectId: z.string().uuid().optional(),
  // The counterparty filters, and they mirror each other: a customer narrows by which vendor it
  // bought from, a vendor by which customer it sold to. Neither can widen the caller's scope —
  // that is fixed from the membership, never from the query.
  sellerOrgId: z.string().uuid().optional(),
  buyerOrgId: z.string().uuid().optional(),
  search: z.string().trim().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export type ListOrdersQuery = z.infer<typeof listOrdersQuerySchema>;

const orgRefSchema = z.object({ id: z.string().uuid(), name: z.string() });

/**
 * The unit a line is counted in, and the form it is supplied in: SNAPSHOTS frozen at checkout,
 * not live catalogue lookups. An order already billed has to keep reading as it was billed even
 * after the catalogue row is renamed or retired — the same rule the quote schemas state.
 *
 * `uom` replaced a free-text `unit` that every checkout filled with the literal 'NoS'. Clients
 * that printed that string now print `uom.symbol`, which says the same thing for a counted line
 * and the truth for one measured in metres.
 */
const uomSnapshotSchema = z
  .object({
    id: z.string().uuid(),
    code: z.string(),
    name: z.string(),
    symbol: z.string(),
    category: z.string(),
  })
  .openapi('OrderUomSnapshot');

const packagingSnapshotSchema = z
  .object({ id: z.string().uuid(), code: z.string(), name: z.string() })
  .openapi('OrderPackagingSnapshot');

/**
 * One order as a list row — the same item shape the vendor's V1 will return, because it is the
 * same commercial document seen from the other side.
 *
 * `project.name` is nullable even though every project kind stores a NOT NULL name: the
 * `projects` supertype has no name of its own, so this is coalesced across the four detail
 * tables, and a row whose detail is somehow missing must read as "unnamed" rather than fail the
 * whole page. `project.type` comes from the supertype, which does hold it, so it is not.
 *
 * `shipments` are counts rather than rows. A list needs "3 shipments, 1 in transit" to render;
 * the rows themselves belong to C2 and C4, and inlining them here would make one page of orders
 * an unbounded read.
 */
export const orderSummarySchema = z
  .object({
    id: z.string().uuid(),
    orderNumber: z.string(),
    // The buyer's PO for this order, frozen at checkout. Null only on an order whose agreement
    // has no number — every existing one was backfilled and checkout stamps each new one.
    poNumber: z.string().nullable(),
    /*
     * One object rather than a flat `projectId` + `projectName` pair, and it carries `type`.
     *
     * The type is what makes the project reachable: every per-service screen is a different
     * route, so a link needs the kind as well as the id (`projectDetailRoute(id, type)` on the
     * frontend). Returning the three together also stops a caller pairing an id with a name
     * from somewhere else.
     */
    project: z.object({
      id: z.string().uuid(),
      name: z.string().nullable(),
      type: z.enum(PROJECT_TYPES),
      /*
       * Sourcing only — null on the other three, which have no BOM.
       *
       * It says whether a line is a PART or a MATERIAL: electrical and mechanical BOMs are
       * bought by part number, `other` is bought by name ("Isopropyl alcohol 99%, 5 L"). The
       * dispatch form asks for the right thing with it, and it is the signal the receipt needs
       * to stop writing a material's name into a column that means MPN.
       */
      bomType: z.enum(BOM_TYPES).nullable(),
    }),
    buyerOrg: orgRefSchema,
    sellerOrg: orgRefSchema,
    // Which of those two the READING org is: the customer tree is always the buyer, the vendor
    // tree always the seller.
    side: z.enum(['buyer', 'seller']),
    // The three axes (docs/28 §3.1).
    status: z.enum(ORDER_STATUSES),
    paymentStatus: z.enum(ORDER_PAYMENT_STATUSES),
    fulfilmentStatus: z.enum(ORDER_FULFILMENT_STATUSES),
    currency: z.string(),
    totalAmount: z.number().int(), // minor units (paise)
    amountPaid: z.number().int(),
    lineCount: z.number().int(),
    shipments: z.object({
      total: z.number().int(), // every shipment that still counts — cancelled ones do not
      inTransit: z.number().int(),
      delivered: z.number().int(),
      received: z.number().int(),
    }),
    createdAt: z.string().datetime(),
  })
  .openapi('OrderSummary');

export type OrderSummary = z.infer<typeof orderSummarySchema>;

/** A page of orders plus the paging envelope. */
export const orderListSchema = z
  .object({
    orders: z.array(orderSummarySchema),
    pagination: z.object(paginationShape),
  })
  .openapi('OrderList');

export type OrderList = z.infer<typeof orderListSchema>;

/**
 * A frozen address snapshot — a copy of an `addresses` row as it stood when the order was placed
 * or the consignment packed. Used for the order's `defaultShipTo` / `defaultShipFrom` and for a
 * shipment's `shipFrom` / `shipTo`, which are the same shape and may legitimately differ from it.
 *
 * NOT registered as `Address` — `billing.schema.ts` already owns that component name, and two
 * components with one name is a silently wrong OpenAPI document.
 *
 * Every field is nullable, and so is the whole object. The source row has only `line1` NOT NULL,
 * and the snapshot columns are themselves nullable jsonb (`ship_from` is empty on consignments
 * drafted before it became required at creation). Promising a complete address would be promising
 * something the column cannot guarantee — and a read endpoint must not 500 over one unusual
 * snapshot.
 */
export const addressSnapshotSchema = z
  .object({
    name: z.string().nullable(), // the addresses row's `contact_name`
    company: z.string().nullable(), // `company_name`
    line1: z.string().nullable(),
    line2: z.string().nullable(),
    city: z.string().nullable(),
    state: z.string().nullable(),
    stateCode: z.string().nullable(),
    pincode: z.string().nullable(), // `postal_code`
    country: z.string().nullable(),
    phone: z.string().nullable(), // `contact_phone`
  })
  .openapi('AddressSnapshot');

export type AddressSnapshot = z.infer<typeof addressSnapshotSchema>;

/**
 * One order line with what has actually happened to it. Every quantity except `orderedQty` and
 * `cancelledQty` is DERIVED by aggregating `shipment_items` (docs/28 §5.7, docs/29 §12.3).
 *
 * `remainingQty` is deliberately not clamped at zero: the §5.7 invariant guarantees it cannot go
 * negative, so a negative value is a real breach (a replacement row whose pointer was nulled), and
 * clamping would hide exactly the failure `ON DELETE RESTRICT` exists to prevent.
 */
export const orderLineFulfilmentSchema = z
  .object({
    orderItemId: z.string().uuid(),
    name: z.string(),
    description: z.string().nullable(),
    uom: uomSnapshotSchema.nullable(),
    // What the line was ORDERED in. Sourcing knows it from the offer; the other three services
    // quote a job rather than a packaged part, so it is null and the dispatcher states the form.
    packaging: packagingSnapshotSchema.nullable(),
    unitAmount: z.number().int(), // minor units (paise), frozen at checkout
    orderedQty: z.number().int(),
    cancelledQty: z.number().int(), // short-closed: agreed never to ship
    allocatedQty: z.number().int(), // on live shipments, DRAFTS INCLUDED
    dispatchedQty: z.number().int(),
    deliveredQty: z.number().int(),
    acceptedQty: z.number().int(),
    rejectedQty: z.number().int(),
    remainingQty: z.number().int(), // orderedQty − cancelledQty − allocatedQty
  })
  .openapi('OrderLineFulfilment');

export type OrderLineFulfilment = z.infer<typeof orderLineFulfilmentSchema>;

/** The goods, in money: each quantity above × its line's frozen `unitAmount` (docs/28 §7.1). */
export const orderValueSummarySchema = z
  .object({
    dispatched: z.number().int(),
    delivered: z.number().int(),
    accepted: z.number().int(),
    rejected: z.number().int(),
  })
  .openapi('OrderValueSummary');

export type OrderValueSummary = z.infer<typeof orderValueSummarySchema>;

/**
 * One row of the customer's own payment schedule, exactly as chosen at checkout. A shipment never
 * creates, resizes or reorders one (D11) — this is here to be read beside the goods, not joined to
 * them.
 */
export const orderInstallmentViewSchema = z
  .object({
    id: z.string().uuid(),
    sequence: z.number().int(),
    label: z.string().nullable(),
    amount: z.number().int(),
    status: z.enum(INSTALLMENT_STATUSES),
    // A `date` column, so this is 'YYYY-MM-DD' — never a full ISO datetime.
    dueDate: z.string().nullable(),
  })
  .openapi('OrderInstallmentView');

export type OrderInstallmentView = z.infer<typeof orderInstallmentViewSchema>;

/**
 * One consignment as a list row. Exported because C4 and C5 return the same component — a second
 * `.openapi('ShipmentSummary')` declared in a future shipments feature would be a duplicate id.
 *
 * `currency` comes from the ORDER: `shipments` has no currency column, because a consignment is
 * priced by the order lines it carries.
 */
export const shipmentSummarySchema = z
  .object({
    id: z.string().uuid(),
    shipmentNumber: z.string(),
    orderId: z.string().uuid(),
    orderNumber: z.string(),
    projectId: z.string().uuid(),
    buyerOrg: orgRefSchema,
    sellerOrg: orgRefSchema,
    status: z.enum(SHIPMENT_STATUSES),
    trackingStatus: z.enum(SHIPMENT_TRACKING_STATUSES),
    carrier: z.string().nullable(),
    trackingNumber: z.string().nullable(),
    trackingUrl: z.string().nullable(),
    itemCount: z.number().int(),
    totalQty: z.number().int(),
    value: z.number().int(), // Σ quantity × the order line's unitAmount
    currency: z.string(),
    expectedDeliveryAt: z.string().datetime().nullable(),
    dispatchedAt: z.string().datetime().nullable(),
    deliveredAt: z.string().datetime().nullable(),
    receivedAt: z.string().datetime().nullable(),
    // The newest event by the carrier's OWN clock (`occurredAt`), not by when we learned of it.
    lastEvent: z
      .object({
        code: z.string(),
        description: z.string(),
        location: z.string().nullable(),
        occurredAt: z.string().datetime(),
      })
      .nullable(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('ShipmentSummary');

export type ShipmentSummary = z.infer<typeof shipmentSummarySchema>;

/**
 * The order detail document (docs/29 C2) — the summary, plus everything needed to answer "where
 * are my goods". The vendor's V2 returns this same document; only `allowedActions` differs.
 */
export const orderFulfilmentDetailSchema = orderSummarySchema
  .extend({
    // The delivery address AGREED ON THE PO, frozen at checkout, and the address place of supply
    // was taxed on (D17). Named `defaultShipTo`, not `shipTo`, because a consignment may
    // legitimately go somewhere else: `shipTo` is reserved for where a box actually went, which
    // only the shipment knows. The vendor's client prefills V3's required `shipTo` from it.
    defaultShipTo: addressSnapshotSchema.nullable(),
    // The vendor's own default dispatch address, read LIVE from its org addresses — not frozen,
    // because nothing is snapshotted until a consignment exists. A prefill for V3's required
    // `shipFrom`. Returned to the customer too — the same address appears on every shipment's
    // `shipFrom` — so both portals read one document.
    defaultShipFrom: addressSnapshotSchema.nullable(),
    releaseRule: z.enum(ORDER_RELEASE_RULES),
    value: orderValueSummarySchema,
    lines: z.array(orderLineFulfilmentSchema),
    // Includes cancelled and returned consignments: this is the history. The `shipments` counts
    // inherited from the summary deliberately exclude cancelled ones — those are what is in flight.
    shipmentList: z.array(shipmentSummarySchema),
    installments: z.array(orderInstallmentViewSchema),
    // Always empty for the customer: a customer does not create shipments (docs/29 §12.5).
    allowedActions: z.array(z.enum(['create_shipment'])),
  })
  .openapi('OrderFulfilmentDetail');

export type OrderFulfilmentDetail = z.infer<typeof orderFulfilmentDetailSchema>;

/**
 * One line of a consignment: how much of an order line is in this box, and what actually arrived.
 *
 * The traceability fields describe the REEL that shipped, not the line that was ordered — the same
 * MPN turns up with a different date code next consignment (docs/28 §5.3). All null for anything
 * that is not a part.
 *
 * The inspection quantities stay null until the customer receives it (C7), rather than defaulting
 * to zero: "not yet inspected" and "inspected, nothing accepted" are different facts.
 */
export const shipmentItemSchema = z
  .object({
    id: z.string().uuid(),
    orderItemId: z.string().uuid(),
    name: z.string(), // from the order line it draws down
    uom: uomSnapshotSchema.nullable(), // from the order line too: what shipped is counted in
    quantity: z.number().int(),
    unitAmount: z.number().int(),
    value: z.number().int(), // quantity × unitAmount
    shippedMpnOrName: z.string().nullable(),
    manufacturer: z.string().nullable(),
    dateCode: z.string().nullable(),
    supplierPartNumber: z.string().nullable(),
    lotNumber: z.string().nullable(),
    manufacturerLotCode: z.string().nullable(),
    countryOfOrigin: z.string().nullable(),
    // What this consignment is actually packed in — the order line's form where it prefilled,
    // the dispatcher's where they changed it.
    packaging: packagingSnapshotSchema.nullable(),
    receivedQty: z.number().int().nullable(),
    acceptedQty: z.number().int().nullable(),
    rejectedQty: z.number().int().nullable(),
    rejectionReason: z.string().nullable(),
  })
  .openapi('ShipmentItem');

export type ShipmentItem = z.infer<typeof shipmentItemSchema>;

/**
 * One entry in a consignment's timeline.
 *
 * Two timestamps, because they genuinely differ: `occurredAt` is when it happened by the carrier's
 * clock, `createdAt` when we learned of it — scans arrive late and out of order.
 *
 * `actor` is null for carrier and system events: nobody clicked anything (docs/28 §5.2).
 */
export const shipmentEventSchema = z
  .object({
    id: z.string().uuid(),
    code: z.string(), // open vocabulary: carrier milestones plus our own lifecycle codes
    source: z.enum(SHIPMENT_EVENT_SOURCES),
    description: z.string(),
    location: z.string().nullable(),
    occurredAt: z.string().datetime(),
    createdAt: z.string().datetime(),
    actor: z
      .object({ membershipId: z.string().uuid(), name: z.string().nullable() })
      .nullable(),
  })
  .openapi('ShipmentEvent');

export type ShipmentEvent = z.infer<typeof shipmentEventSchema>;

/**
 * Where the ORDER's money stands against its goods — order-level, not this consignment's
 * (docs/28 §7.1, D11). On the shipment so the screen can explain a blocked dispatch without a
 * second call.
 *
 * `coverageShortfall` is the GATE's shortfall, not raw arithmetic: 0 under `on_delivery` however
 * far the money is behind, because nothing is being withheld.
 */
export const orderPaymentViewSchema = z
  .object({
    releaseRule: z.enum(ORDER_RELEASE_RULES),
    amountPaid: z.number().int(),
    dispatchedValue: z.number().int(),
    coverageShortfall: z.number().int(),
  })
  .openapi('OrderPaymentView');

export type OrderPaymentView = z.infer<typeof orderPaymentViewSchema>;

/** What the customer may do to a consignment next, by status (docs/29 §12.7). */
export const SHIPMENT_CUSTOMER_ACTIONS = [
  'receive',
  'report_issue',
  'pay_installment',
] as const;

/**
 * What the VENDOR may do next (docs/29 §12.7). Five of these are the `action` values the single
 * transition endpoint accepts (D19); `edit` is V6, `update_tracking` is V9 and `add_event` is V10.
 *
 * `attach_document` is absent because `shipment_documents` is deferred (D15). Advertising an action
 * nothing implements is the same mistake as offering `create_shipment` on a fully allocated order:
 * the whole value of server-sent actions is that every one of them is real.
 */
export const SHIPMENT_VENDOR_ACTIONS = [
  'edit',
  'ready',
  'dispatch',
  'deliver',
  'return',
  'cancel',
  'update_tracking',
  'add_event',
] as const;

/** Either side's vocabulary — the response carries the caller's own (§12.1). */
export const SHIPMENT_ACTIONS = [
  ...SHIPMENT_CUSTOMER_ACTIONS,
  ...SHIPMENT_VENDOR_ACTIONS,
] as const;

/**
 * One consignment in full (docs/29 C5) — the summary, plus what is in the box, where it has been,
 * and where the order's money stands.
 */
/**
 * One paper on a consignment, as a screen reads it.
 *
 * `downloadUrl` is minted per request from the stored S3 key and expires — it is never stored,
 * and a null one means the row is a challan that was numbered but never rendered.
 */
export const shipmentDocumentSchema = z
  .object({
    id: z.string().uuid(),
    kind: z.enum(SHIPMENT_DOCUMENT_KINDS),
    source: z.enum(SHIPMENT_DOCUMENT_SOURCES),
    // What is printed on the paper, whoever issued it.
    docNumber: z.string().nullable(),
    docDate: z.string().nullable(),
    documentId: z.string().uuid().nullable(),
    filename: z.string().nullable(),
    downloadUrl: z.string().nullable(),
    // Present only on the generated challan, so a screen can show its type and note without a
    // second read.
    challan: z
      .object({
        id: z.string().uuid(),
        purpose: z.enum(DELIVERY_CHALLAN_PURPOSES),
        notes: z.string().nullable(),
        cancelledAt: z.string().datetime().nullable(),
        cancelReason: z.string().nullable(),
      })
      .nullable(),
    createdAt: z.string().datetime(),
  })
  .openapi('ShipmentDocument');

/**
 * The challan as a screen reads it.
 *
 * No parties, no lines and no totals: they are read through the consignment when the document is
 * rendered, because the PDF is the frozen record and nothing re-renders from data (docs/40 §2).
 */
export const deliveryChallanSchema = z
  .object({
    id: z.string().uuid(),
    shipmentId: z.string().uuid(),
    challanNumber: z.string(),
    challanDate: z.string(),
    purpose: z.enum(DELIVERY_CHALLAN_PURPOSES),
    notes: z.string().nullable(),
    /*
     * The filed PDF. Null until the renderer hands one back — a challan is numbered before it is
     * drawn — which is also what `renderChallanDocument` tests to decide whether a render is
     * still owed.
     *
     * Replaces `documentGeneratedAt`, which lived on `delivery_challans` beside a second pointer
     * at the same file (docs/46 decision 10). `documents` is where every other generated PDF
     * lives, and one pointer cannot disagree with itself.
     */
    documentId: z.string().uuid().nullable(),
    // The row's `created_at`. The challan's own `issued_at` was already the same instant.
    issuedAt: z.string().datetime(),
    cancelledAt: z.string().datetime().nullable(),
    cancelReason: z.string().nullable(),
  })
  .openapi('DeliveryChallan');

export type DeliveryChallanDto = z.infer<typeof deliveryChallanSchema>;

/**
 * Which stock to print the shipping labels on.
 *
 * Inches, because label stock is sold and loaded in inches. 4x6in is the shipping standard and
 * the default; it is also the MINIMUM, so the bound here is the one the service enforces against
 * the short and long sides rather than a free range. Larger stock gets the same arrangement with
 * more room, and only the default size is filed as the consignment's label (docs/46 decision 8).
 */
export const shipmentLabelsQuerySchema = z
  .object({
    widthIn: z.coerce.number().min(4).max(12).default(4),
    heightIn: z.coerce.number().min(4).max(12).default(6),
  })
  .strict();

export type ShipmentLabelsQuery = z.infer<typeof shipmentLabelsQuerySchema>;

/**
 * Attach a file that someone else issued — an e-way bill, a tax invoice, a challan cut elsewhere.
 *
 * NOT every role: the shipping label is rendered and filed by the server, so an upload into that
 * slot would be a second answer to a question the server already answers, and the next `ready` or
 * `dispatch` would overwrite it regardless.
 */
export const attachShipmentDocumentSchema = z
  .object({
    kind: z.enum(UPLOADABLE_SHIPMENT_DOCUMENT_KINDS),
    // From an upload of type `document`. The file must already belong to this org.
    documentId: z.string().uuid(),
    // What is printed on it. Optional because a scan of a challan may be filed before anyone
    // reads the number off it.
    docNumber: z.string().trim().min(1).max(60).nullish(),
    docDate: z.string().date().nullish(),
  })
  .strict();

/**
 * Issue the challan. The server allocates the number and freezes the date; the client supplies
 * only what the act of issuing creates and nothing else knows.
 */
export const issueChallanSchema = z
  .object({
    purpose: z.enum(DELIVERY_CHALLAN_PURPOSES),
    notes: z.string().trim().min(1).max(2000).nullish(),
  })
  .strict();

/** Void a numbered challan. The number is never reused — the series stays gapless. */
export const cancelChallanSchema = z
  .object({ reason: z.string().trim().min(1).max(500) })
  .strict();

export type AttachShipmentDocumentInput = z.infer<typeof attachShipmentDocumentSchema>;
export type IssueChallanInput = z.infer<typeof issueChallanSchema>;
export type CancelChallanInput = z.infer<typeof cancelChallanSchema>;
export type ShipmentDocument = z.infer<typeof shipmentDocumentSchema>;

export const shipmentDetailSchema = shipmentSummarySchema
  .extend({
    /*
     * What KIND of project this consignment belongs to.
     *
     * The summary carries a bare `projectId`, which is enough to link but not to decide
     * anything. The dispatch form asks for an MPN only where a line is bought by one — sourcing
     * on an electrical or mechanical BOM — and the edit modal had no way to make that call, so
     * it asked everyone for an MPN and got product names back.
     *
     * No `name` here, unlike the order's `project`: four joins to resolve a string nothing on a
     * consignment screen displays. `type` and `bomType` are what the form actually reads.
     */
    project: z.object({
      id: z.string().uuid(),
      type: z.enum(PROJECT_TYPES),
      // Sourcing only — null on the other three, which have no BOM.
      bomType: z.enum(BOM_TYPES).nullable(),
    }),
    shipFrom: addressSnapshotSchema.nullable(),
    shipTo: addressSnapshotSchema.nullable(),
    eWayBill: z
      .object({ number: z.string(), validUntil: z.string().datetime().nullable() })
      .nullable(),
    challanNumber: z.string().nullable(),
    vehicleNumber: z.string().nullable(),
    challanDate: z.string().datetime().nullable(),
    /*
     * How the consignment is packed (docs/46 phase 0). Replaces the `packages` jsonb, which held
     * the box count twice — as `count` and as `boxes.length` — with nothing making them agree.
     *
     * BREAKING: per-box dimensions are gone rather than migrated. Nothing collected them, nothing
     * read them, and keeping an array nobody fills beside an authoritative total is how the
     * contradiction got there.
     */
    boxCount: z.number().int().positive(),
    totalWeightKg: z.number().nullable(),
    shipmentType: z.enum(SHIPMENT_TYPES),
    transportMode: z.enum(SHIPMENT_TRANSPORT_MODES).nullable(),
    readyAt: z.string().datetime().nullable(),
    lastTrackedAt: z.string().datetime().nullable(),
    items: z.array(shipmentItemSchema),
    events: z.array(shipmentEventSchema), // newest first
    /*
     * The seller's letterhead identity and where the supply is taxed — what a delivery challan
     * prints that the consignment itself does not know (docs/40).
     *
     * Generic `taxId` + `taxIdType` ('gstin' | 'vat' | 'ein'), never a `gstin` field: the same
     * two columns serve every jurisdiction with no schema change. Null where the org has filled
     * in no billing profile, and the challan then prints the line blank rather than guessing.
     */
    sellerBilling: z
      .object({
        legalName: z.string().nullable(),
        tradeName: z.string().nullable(),
        // Generic, never `gstin`: 'gstin' | 'vat' | 'ein' | … so one pair serves every regime.
        taxId: z.string().nullable(),
        taxIdType: z.string().nullable(),
        line1: z.string().nullable(),
        line2: z.string().nullable(),
        city: z.string().nullable(),
        state: z.string().nullable(),
        postalCode: z.string().nullable(),
        country: z.string().nullable(),
      })
      .nullable(),
    placeOfSupply: z.string().nullable(),
    // The consignment's paperwork (docs/40). Both sides read the same list: a vendor to check
    // what it attached, a customer to open what arrived with the goods.
    documents: z.array(shipmentDocumentSchema),
    orderPayment: orderPaymentViewSchema,
    // The CALLER's actions: a customer sees receive / report_issue / pay_installment, a vendor
    // sees ready / dispatch / deliver / return / cancel / edit. One field, whichever side asked.
    allowedActions: z.array(z.enum(SHIPMENT_ACTIONS)),
  })
  .openapi('ShipmentDetail');

export type ShipmentDetail = z.infer<typeof shipmentDetailSchema>;

/**
 * An address supplied when creating or editing a consignment (docs/29 V3, V6).
 *
 * Deliberately NOT `addressSnapshotSchema`. That one describes what was READ from a frozen jsonb
 * column, so every field is nullable-but-present and unbounded — it must accept whatever is
 * already stored. This describes what a client may SEND, so every field is optional (send what you
 * have) and bounded (nothing unbounded reaches a jsonb column). The two shapes are close enough to
 * look redundant and differ in exactly the way input and output should.
 */
export const shipmentAddressInputSchema = z
  .object({
    name: z.string().trim().min(1).max(200).nullish(),
    company: z.string().trim().min(1).max(200).nullish(),
    // REQUIRED, alone among these, and it is what stops `{}` being a valid address. Every field
    // being optional made `toStoredAddress({})` return ten nulls — which would freeze an empty
    // address onto a consignment as though one had been given, and let a V6 PATCH clear an
    // address the schema deliberately made unclearable. The source `addresses` row has exactly
    // one NOT NULL column, and this is it: an address without a first line is not an address.
    line1: z.string().trim().min(1).max(300),
    line2: z.string().trim().min(1).max(300).nullish(),
    city: z.string().trim().min(1).max(120).nullish(),
    state: z.string().trim().min(1).max(120).nullish(),
    stateCode: z.string().trim().min(1).max(10).nullish(),
    pincode: z.string().trim().min(1).max(20).nullish(),
    country: z.string().trim().min(1).max(2).nullish(), // ISO 3166-1 alpha-2
    phone: z.string().trim().min(1).max(30).nullish(),
  })
  .openapi('ShipmentAddressInput');

/**
 * One line of a new consignment: how much of an order line goes in this box, and what actually
 * ships (docs/29 V3).
 *
 * `quantity` is bounded by what is left to allocate on that line — a limit this schema cannot
 * know, so it is enforced under the §5.7 lock and refused with `SHIPMENT_OVER_ALLOCATED`. All this
 * can say is that it must be a positive whole number.
 *
 * The traceability fields describe the REEL that ships rather than the line that was ordered, so
 * they are optional: only component sourcing has an MPN at all (docs/28 §5.8). `dateCode` is
 * bounded but otherwise unconstrained — YYWW is the common case, not the only one, and a format
 * check would refuse a legitimate reel (D13).
 */
export const createShipmentItemSchema = z
  .object({
    orderItemId: z.string().uuid(),
    quantity: z.number().int().positive(),
    // The MPN where the thing shipped has one, its name where it does not (see the column).
    shippedMpnOrName: z.string().trim().min(1).max(120).nullish(),
    manufacturer: z.string().trim().min(1).max(120).nullish(),
    dateCode: z.string().trim().min(1).max(16).nullish(),
    /*
     * The SELLER's own code for this part, in their catalogue — their SKU, not ours and not the
     * manufacturer's. Entered beside the date code because it is read off the same paperwork.
     *
     * Free text, deliberately: it is the seller's scheme, we do not control its shape, and the
     * same vendor legitimately ships one part under two SKUs. Optional like its neighbours — a
     * board, a built product or a service line has no SKU, and a vendor may simply not supply
     * one.
     */
    supplierPartNumber: z.string().trim().min(1).max(100).nullish(),
    // Two lots, not one. `lotNumber` is the VENDOR's own reference for what they picked;
    // `manufacturerLotCode` is what is printed on the reel by whoever made the part, and it is
    // the one a recall names. Both are read off the same label at the same moment, which is why
    // they are entered here beside the date code rather than on a second screen.
    lotNumber: z.string().trim().min(1).max(64).nullish(),
    manufacturerLotCode: z.string().trim().min(1).max(64).nullish(),
    countryOfOrigin: z.string().trim().min(1).max(64).nullish(),
    /*
     * The form this line is packed in, as an id from `global_packagings` — the server resolves
     * it and freezes the snapshot, exactly as the quote write paths do with `packagingId`.
     *
     * It was free text with no field on the dispatch form, which is why it was null on 177 of
     * 186 rows and the nine that were filled held 'cut_tape' and 'Reel': two spellings of two
     * forms the catalogue already names. An id cannot be spelled two ways, and it is what lets
     * a receiver compare the form claimed at dispatch with the one read at the gate.
     */
    packagingId: z.string().uuid().nullish(),
  })
  .openapi('CreateShipmentItem');

/**
 * Create a draft consignment against an order (docs/29 V3).
 *
 * `items` is capped so one request cannot become an unbounded write; a component-sourcing order
 * of a few hundred MPNs is the realistic ceiling.
 *
 * A line appearing twice is rejected by the service rather than here — `shipment_items` has a
 * unique `(shipment_id, order_item_id)`, so it would otherwise surface as a constraint violation
 * instead of a sentence explaining the problem.
 */
/**
 * How a consignment is packed, and how it travels (docs/46 phase 0 and decision 6).
 *
 * Four plain fields where there was one jsonb object. The column is a real integer with a
 * `> 0` CHECK now, so the shape the old schema was the last line of defence for is enforced by
 * the database rather than only at the boundary.
 *
 * `totalWeightKg` is a plain number rather than an integer: 14.5 kg is ordinary. `boxCount` is a
 * whole number of boxes, and `1` is its default everywhere, which is what lets the shipping
 * label always have an N to print in "Box n of N".
 *
 * `shipmentType` is a DECLARATION the vendor confirms, not `shipTo.country !== shipFrom.country`:
 * it decides which documents are legally required and a customs officer may act on it.
 */
export const shipmentPackagingFields = {
  boxCount: z.number().int().positive().max(100_000),
  totalWeightKg: z.number().nonnegative(),
  shipmentType: z.enum(SHIPMENT_TYPES),
  transportMode: z.enum(SHIPMENT_TRANSPORT_MODES),
};

export const createShipmentSchema = z
  .object({
    items: z.array(createShipmentItemSchema).min(1).max(200),
    // Both addresses are REQUIRED, with no server-side fallback. The client prefills them from the
    // order detail's `defaultShipTo` / `defaultShipFrom` and sends back what the vendor confirmed,
    // so the addresses frozen onto the consignment are always ones a person looked at — a silent
    // copy could ship to, or declare a dispatch from, an address nobody on the vendor side saw.
    shipTo: shipmentAddressInputSchema,
    shipFrom: shipmentAddressInputSchema,
    /*
     * How it is packed, stated when the consignment is PLANNED rather than when it is marked
     * ready.
     *
     * It used to be collected only by the `ready` transition, which made marking a consignment
     * ready a data-entry step: the one moment whose meaning is "the boxes are packed and the
     * paperwork is done" asked how many boxes there were. Counting them belongs with deciding
     * what goes in them, so it is asked here, beside the lines.
     *
     * All optional, and the `ready` transition still accepts them, so a consignment created
     * without a count is still correctable through the edit endpoint or at `ready`. The column's
     * `NOT NULL DEFAULT 1` is what makes the old `PACKAGES_REQUIRED` refusal unnecessary: there
     * is no consignment without a box count to refuse.
     */
    boxCount: shipmentPackagingFields.boxCount.optional(),
    totalWeightKg: shipmentPackagingFields.totalWeightKg.nullish(),
    shipmentType: shipmentPackagingFields.shipmentType.optional(),
    transportMode: shipmentPackagingFields.transportMode.nullish(),
    note: z.string().trim().min(1).max(2000).nullish(),
  })
  .openapi('CreateShipmentRequest');

export type CreateShipmentInput = z.infer<typeof createShipmentSchema>;
export type CreateShipmentItemInput = z.infer<typeof createShipmentItemSchema>;

/**
 * Edit a consignment that has not left yet (docs/29 V6).
 *
 * **Absent and null mean different things**, and the difference is load-bearing:
 *
 *   - a field left OUT is untouched;
 *   - a field sent as `null` is cleared.
 *
 * Which is why `shipTo` and `shipFrom` are `.optional()` and not `.nullish()`: both are required
 * when the consignment is created, so an address can be replaced but never removed. (Only
 * `ship_to_snapshot` is NOT NULL in the database; `ship_from_snapshot` stays nullable for
 * consignments drafted before `shipFrom` became required.) `totalWeightKg`, `transportMode` and `note`
 * are genuinely clearable, and say so. `boxCount` and `shipmentType` are NOT: both are NOT NULL
 * in the database, so there is no cleared state for either to mean.
 *
 * `items` is a WHOLE replacement, not a patch — the allocation is re-derived from what is sent,
 * under the §5.7 lock, with this consignment's own current rows excluded from the ceiling so that
 * re-sending the same quantity is not mistaken for doubling it.
 *
 * An entirely empty body is refused by the service: it would write an `updated` event recording
 * that nothing changed.
 */
export const updateShipmentSchema = z
  .object({
    items: z.array(createShipmentItemSchema).min(1).max(200).optional(),
    shipTo: shipmentAddressInputSchema.optional(),
    shipFrom: shipmentAddressInputSchema.optional(),
    boxCount: shipmentPackagingFields.boxCount.optional(),
    totalWeightKg: shipmentPackagingFields.totalWeightKg.nullish(),
    shipmentType: shipmentPackagingFields.shipmentType.optional(),
    transportMode: shipmentPackagingFields.transportMode.nullish(),
    note: z.string().trim().min(1).max(2000).nullish(),
  })
  .openapi('UpdateShipmentRequest');

export type UpdateShipmentInput = z.infer<typeof updateShipmentSchema>;

/**
 * The consignment state machine (docs/28 §6), as DATA rather than as a switch.
 *
 * One table, three readers: the transition endpoint validates against it, `vendorActions` derives
 * what to advertise from it, and V6's editable window is the same idea. Before this existed the
 * ladder was written out twice — once in the action list and once in the endpoint — which is
 * exactly how a response comes to offer a button the server then refuses.
 */
export const SHIPMENT_EDITABLE_STATUSES = ['draft', 'ready_to_dispatch'] as const;

export const SHIPMENT_TRANSITION_ACTIONS = [
  'ready',
  'dispatch',
  'deliver',
  'return',
  'cancel',
] as const;

export type ShipmentTransitionAction = (typeof SHIPMENT_TRANSITION_ACTIONS)[number];

/** The status each action moves a consignment TO — the `to` half of the `details` an
 *  `INVALID_SHIPMENT_TRANSITION` carries, so a client can say what it tried to do. */
export const SHIPMENT_TRANSITION_TARGET = {
  ready: 'ready_to_dispatch',
  dispatch: 'dispatched',
  deliver: 'delivered',
  return: 'returned',
  cancel: 'cancelled',
} as const;

/** Which statuses each action may be applied FROM. `return` and `deliver` share `dispatched`:
 *  a consignment in transit either arrives or comes back. */
export const SHIPMENT_TRANSITIONS = {
  ready: ['draft'],
  dispatch: ['ready_to_dispatch'],
  deliver: ['dispatched'],
  return: ['dispatched'],
  cancel: ['draft', 'ready_to_dispatch'],
} as const;

export const isShipmentEditable = (status: string): boolean =>
  (SHIPMENT_EDITABLE_STATUSES as readonly string[]).includes(status);

export const canTransition = (
  action: ShipmentTransitionAction,
  status: string,
): boolean => (SHIPMENT_TRANSITIONS[action] as readonly string[]).includes(status);

/**
 * The tracking milestones a vendor may record by hand (docs/29 V10), while no carrier feed exists.
 *
 * Every code except `note` is also a `trackingStatus` value, and recording it moves the shipment's
 * `trackingStatus` to match. `note` adds to the timeline only.
 *
 * Deliberately absent:
 *   - `picked_up` — the `dispatch` transition sets it, from the moment the carrier has the goods;
 *   - `delivered` — the `deliver` transition, so delivery always goes through its own rules and
 *     moves the lifecycle, not just the tracking;
 *   - `returned_to_origin` — the `return` transition, which also releases the allocation.
 */
export const SHIPMENT_MANUAL_EVENT_CODES = [
  'in_transit',
  'out_for_delivery',
  'delivery_attempted',
  'delayed',
  'exception',
  'note',
] as const;

export type ShipmentManualEventCode = (typeof SHIPMENT_MANUAL_EVENT_CODES)[number];

/**
 * How far a hand-entered time may be out, in EITHER direction, before we stop believing it.
 *
 * Two things put it out, and neither is the vendor's fault: the skew between their device's clock
 * and this server's, and a date-time picker that only has minutes, so "10:26" arrives as 10:26:00
 * against a dispatch recorded at 10:26:34.
 *
 * Ahead of the clock it is a REFUSAL, because a future stamp pins the timeline — a dispatch dated
 * next March makes every later milestone "before dispatch". Behind the dispatch it is a CLAMP to
 * the dispatch time, because the vendor meant "just now" and rejecting it would make them re-type a
 * time that was already right.
 *
 * One number for both, shared by the transition timestamps and V10's `occurredAt`, so there is a
 * single answer to "how far out may a clock be".
 */
export const CLOCK_GRACE_MS = 5 * 60 * 1000;

/**
 * A timestamp a CLIENT sends, as opposed to one we print.
 *
 * `Z` and an offset (`2026-09-16T15:56:00+05:30`) are both accepted, because a date picker bound to
 * the vendor's own clock produces the offset form — demanding `Z` made the frontend convert by hand,
 * and a conversion applied twice is what filed a 10:26 dispatch as 04:56.
 *
 * A string with NO zone (`2026-09-16T15:56:00`) is still refused: this server runs in UTC and has
 * no way to know whose afternoon that was.
 *
 * Nothing downstream changes. `new Date()` resolves either form to the same instant, the columns are
 * `timestamptz`, and every response is serialised back as UTC.
 */
const inboundTimestamp = z.iso.datetime({ offset: true });

/**
 * A carrier's tracking page, as a link both portals RENDER — which is why the scheme is pinned.
 *
 * A bare `url()` accepts anything the URL parser does, `javascript:alert(1)` included, and this
 * value is handed to the customer's screen as a "track this consignment" link. `http`/`https` is
 * the only thing a tracking page is ever served over, so anything else is either a mistake or an
 * attempt to store a link that should not be clicked.
 *
 * The hostname is deliberately NOT constrained: carriers publish tracking under every kind of
 * domain, and a staging host has to work too.
 */
const trackingUrlSchema = z
  .url({
    protocol: /^https?$/,
    error: 'A tracking link must start with http:// or https://',
  })
  .max(500);

/** The window for V9 (correct the carrier details) and V10 (record a milestone): while the goods
 *  are with the carrier. Before dispatch there is nothing to track and the draft is edited through
 *  V6 instead; once delivered or returned, the journey is history. */
export const isShipmentInTransit = (status: string): boolean => status === 'dispatched';

/**
 * Record a tracking milestone by hand (docs/29 V10).
 *
 * `occurredAt` exists because a scan is routinely entered after the fact — the vendor calls the
 * carrier in the evening and records the morning's "out for delivery". Omitted, it is now.
 *
 * `description` is optional for a milestone (a readable default is written) but a `note` without
 * one says nothing; the service refuses that rather than a refinement here, so the request stays a
 * plain object in the OpenAPI document.
 */
export const addShipmentEventSchema = z
  .object({
    code: z.enum(SHIPMENT_MANUAL_EVENT_CODES),
    description: z.string().trim().min(1).max(500).nullish(),
    location: z.string().trim().min(1).max(200).nullish(),
    occurredAt: inboundTimestamp.optional(),
  })
  .openapi('AddShipmentEventRequest');

export type AddShipmentEventInput = z.infer<typeof addShipmentEventSchema>;

/**
 * The e-way bill as SENT — both halves together.
 *
 * `validUntil` is the validity window printed on the generated bill (we do not compute it from
 * distance), and it is REQUIRED with the number because a bill without one is not a state the
 * document has: every generated bill carries a validity, and a number whose validity we do not know
 * cannot be checked against the vehicle's journey.
 *
 * It also removes an ambiguity that lost data. The pair is written as a unit, so on V9 an absent
 * `validUntil` used to mean "clear it", and re-saving a form that posted only the number wiped a
 * date nobody had touched. Now the two travel together, and `eWayBill: null` clears both — one way
 * to say "no bill", instead of two that differ by accident.
 *
 * The number itself stays free text: India's is 12 digits, but Brazil, Mexico and Turkey number
 * their equivalents differently, and a hard rule here would refuse a legitimate foreign consignment.
 */
export const eWayBillInputSchema = z
  .object({
    number: z.string().trim().min(1).max(32),
    validUntil: inboundTimestamp,
  })
  .openapi('EWayBillInput');

/**
 * Correct how a dispatched consignment is being carried (docs/29 V9) — a mistyped AWB, an e-way
 * bill generated after the truck left, a new ETA.
 *
 * **Absent and null mean different things**, as on V6: a field left out is untouched, a field sent
 * as `null` is cleared. `carrier` and `trackingNumber` are `.optional()` rather than `.nullish()`
 * because `dispatch` requires both — they can be corrected, never removed. The addresses and items
 * are deliberately not here: they are on the AWB, the e-way bill and the invoice, so a change to
 * them after dispatch is a return and a new consignment, not an edit.
 *
 * An empty body is refused by the service. A body that changes nothing is accepted and writes no
 * event, so a client re-saving an unchanged form does not litter the timeline.
 */
export const updateShipmentTrackingSchema = z
  .object({
    carrier: z.string().trim().min(1).max(120).optional(),
    trackingNumber: z.string().trim().min(1).max(64).optional(),
    /*
     * Correctable, unlike at dispatch where it is merely recorded. A registration is read off a
     * truck and typed in a hurry, so it is exactly the kind of value that is wrong and has to be
     * fixed — and the buyer's gate checks the paperwork against it. `nullish` because clearing
     * it is meaningful: the consignment turned out not to move by road.
     */
    vehicleNumber: z.string().trim().min(1).max(64).nullish(),
    trackingUrl: trackingUrlSchema.nullish(),
    eWayBill: eWayBillInputSchema.nullish(),
    expectedDeliveryAt: inboundTimestamp.nullish(),
  })
  .openapi('UpdateShipmentTrackingRequest');

export type UpdateShipmentTrackingInput = z.infer<typeof updateShipmentTrackingSchema>;

/**
 * Move a consignment along its lifecycle (docs/28 D19).
 *
 * ONE endpoint, five actions, discriminated on `action` — reversing §12.1's original one-path-per-
 * transition. The reason only became clear once `allowedActions` existed: the server already names
 * the actions, so the natural call is for the client to post the name back. Five bespoke paths make
 * the client map names to URLs, which is the state machine leaking out of the server again.
 *
 * Each action keeps its own required body, which is what a discriminated union is for — `dispatch`
 * cannot be sent without a carrier, and `cancel` cannot be sent without a reason, as a matter of
 * type rather than of runtime checking.
 *
 * The accepted timestamps (`dispatchedAt`, `deliveredAt`, `returnedAt`) exist because these events
 * are frequently recorded after the fact — a vendor enters Monday's dispatch on Tuesday. Sending
 * one means "this already happened, at that moment".
 *
 * Omitted OR null, they are the server's clock. Null is accepted rather than refused because a
 * form whose date field was left empty posts `null`, and "no date given" and "the vendor is doing
 * this now" are the same thing here — unlike the optional TEXT above, where null means "clear it".
 */
export const transitionShipmentSchema = z
  .discriminatedUnion('action', [
    z.object({
      action: z.literal('ready'),
      /*
       * Still accepted, because marking ready is the last moment a warehouse can correct what it
       * actually packed — and the shipping label is rendered on this transition, so a count
       * corrected here is the count that gets printed.
       *
       * No longer REQUIRED. `box_count` is NOT NULL DEFAULT 1, so there is no "said nothing"
       * state left for `PACKAGES_REQUIRED` to refuse.
       */
      boxCount: shipmentPackagingFields.boxCount.optional(),
      totalWeightKg: shipmentPackagingFields.totalWeightKg.nullish(),
      shipmentType: shipmentPackagingFields.shipmentType.optional(),
      transportMode: shipmentPackagingFields.transportMode.nullish(),
    }),
    z.object({
      action: z.literal('dispatch'),
      carrier: z.string().trim().min(1).max(120),
      trackingNumber: z.string().trim().min(1).max(64),
      trackingUrl: trackingUrlSchema.nullish(),
      eWayBill: eWayBillInputSchema.nullish(),
      // The vendor's delivery challan. Optional, and each half on its own: a challan number with
      // no date is still worth carrying to the gate.
      challanNumber: z.string().trim().min(1).max(100).nullish(),
      challanDate: inboundTimestamp.nullish(),
      // The vehicle or LR number. Distinct from `trackingNumber`, which is the carrier's
      // reference for a parcel: for road freight there is no parcel to look up, and what
      // identifies the movement is the registration the buyer's gate reads off the truck.
      vehicleNumber: z.string().trim().min(1).max(64).nullish(),
      dispatchedAt: inboundTimestamp.nullish(),
      expectedDeliveryAt: inboundTimestamp.nullish(),
    }),
    z.object({
      action: z.literal('deliver'),
      deliveredAt: inboundTimestamp.nullish(),
      // No column for this: it goes on the event, where it is actually readable. `shipments` has
      // `received_by_membership_id` for the CUSTOMER's inspector, which is a different person.
      receivedByName: z.string().trim().min(1).max(120).nullish(),
    }),
    z.object({
      action: z.literal('return'),
      reason: z.string().trim().min(1).max(500),
      returnedAt: inboundTimestamp.nullish(),
    }),
    z.object({
      action: z.literal('cancel'),
      reason: z.string().trim().min(1).max(500),
    }),
  ])
  .openapi('ShipmentTransitionRequest');

export type TransitionShipmentInput = z.infer<typeof transitionShipmentSchema>;
