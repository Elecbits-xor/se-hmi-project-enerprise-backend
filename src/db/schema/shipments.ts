import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import {
  shipmentEventSource,
  shipmentItemResolution,
  shipmentStatus,
  shipmentTrackingStatus,
} from './enums.js';
import { memberships } from './identity.js';
import { orderItems, orders } from './orders.js';
import { projects } from './projects.js';

/**
 * Dispatch (docs/28). An order is ONE agreement; the goods against it move in as many
 * consignments as stock allows, and each consignment is a `shipments` row.
 *
 * Two things this deliberately does NOT do:
 *
 *   - It does not become a second order. Quantity, price and terms stay on `orders` /
 *     `order_items`; a shipment only says which of that quantity physically left, when, and
 *     with whom. Shipped and delivered quantity per line are therefore DERIVED by summing
 *     `shipment_items`, never stored on the order line — a stored copy is a second source of
 *     truth for a number the allocation already holds.
 *   - It does not touch money. A shipment creates no installment and carries no amount: the
 *     customer's payment schedule and the vendor's shipment schedule are independent, and meet
 *     only through value (docs/28 §7.1, D11). A shipment's worth is Σ quantity × the order
 *     line's frozen `unit_amount`, computed when something needs it.
 */

/**
 * shipments — one physical consignment against one order.
 *
 * `order_id` is RESTRICT, not CASCADE: a dispatched consignment is a legal record (it carries
 * the e-way bill and, later, its own tax invoice), so it outranks a delete of the order the
 * way an order outranks a delete of its project.
 *
 * `project_id`, `org_id` and `seller_org_id` are denormalized from the order so the vendor's
 * dispatch inbox and the customer's tracking board are single-table reads. The composite FK
 * below is what keeps those three copies honest — the same trick `boxbuild_quote_offers` uses.
 *
 * TWO statuses, on purpose. `status` is the lifecycle (§6): who may act next, and the only one
 * a person drives. `tracking_status` is the latest carrier milestone, which moves on its own
 * while the lifecycle sits still at `dispatched` — a box can be `in_transit`, then
 * `out_for_delivery`, then `delivery_attempted`, without anyone touching the shipment. Keeping
 * them apart is what stops "where is it" from being answered with "who may click what".
 */
export const shipments = pgTable(
  'shipments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),

    // Denormalized from the order; held honest by `shipments_order_fk` below.
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'restrict' }),
    orgId: uuid('org_id').notNull(), // the CUSTOMER org (buyer)
    sellerOrgId: uuid('seller_org_id').notNull(), // the VENDOR org that ships

    // From `number_sequences` (kind = shipment), allocated in the same transaction that
    // inserts the row, exactly as an order number is: SHP/2026-27/0045.
    shipmentNumber: text('shipment_number').notNull().unique(),

    status: shipmentStatus('status').notNull().default('draft'),
    trackingStatus: shipmentTrackingStatus('tracking_status')
      .notNull()
      .default('not_dispatched'),

    /**
     * Frozen addresses, per shipment rather than inherited.
     *
     * `ship_to` defaults from `orders.shipping_snapshot` but is its own copy: large buyers
     * split deliveries across sites, and for assembly the parts go to the assembler rather
     * than the customer. A different delivery state can also change the place of supply on
     * that consignment's invoice, so the address has to be pinned to the consignment.
     *
     * `ship_from` is nullable only until the vendor packs: a draft may exist before anyone
     * has said which warehouse it leaves from.
     */
    shipToSnapshot: jsonb('ship_to_snapshot').notNull(),
    shipFromSnapshot: jsonb('ship_from_snapshot'),

    // Who is carrying it and how to follow it. Null until dispatch.
    carrier: text('carrier'),

    /**
     * The vehicle or LR number the consignment travels on — the registration a gate clerk reads
     * off the truck in front of them.
     *
     * Distinct from `tracking_number`, which is the CARRIER's reference for a parcel and is
     * looked up on a website. For road freight, which is most of this, there is no parcel to
     * track: what identifies the movement is the vehicle, and it is the one thing the buyer's
     * gate can check against the paperwork without leaving the gate.
     *
     * Recorded at dispatch by the vendor and stamped onto the receipt (`inwards.vehicle_number`),
     * which until now the gate had to type from the challan. Optional: air and courier
     * consignments have a tracking number instead, and a draft has neither.
     */
    vehicleNumber: text('vehicle_number'),
    trackingNumber: text('tracking_number'), // AWB / LR number
    trackingUrl: text('tracking_url'),

    // India, per consignment above the prescribed value. Kept as plain columns rather than
    // inside `packages` because dispatch validates them and the customer's copy shows them.
    // A government-issued electronic movement document for a shipment/consignment.
    // It has a validity period for transporting the goods. The validity is primarily determined based on the distance the goods need to travel, with special rules for certain consignments.
    eWayBillNumber: text('e_way_bill_number'),
    eWayBillGeneratedAt: timestamp('e_way_bill_generated_at', {
      withTimezone: true,
    }),
    eWayBillValidUntil: timestamp('e_way_bill_valid_until', { withTimezone: true }),

    // The vendor's delivery challan (DC) — the paper that travels with the goods. The vendor
    // issues it, so the vendor records it here, and dispatch copies it onto the buyer's receipt so
    // the gate checks the paper against it instead of typing it in. Optional: not every consignment
    // moves under a challan (an invoice can travel instead).
    challanNumber: text('challan_number'),
    challanDate: timestamp('challan_date', { withTimezone: true }),

    // { count, totalWeightKg, boxes: [{ lengthCm, widthCm, heightCm, weightKg }] } — jsonb
    // because a consignment's packing list is descriptive, and nothing queries inside it.
    packages: jsonb('packages'),

    // Why it was cancelled or came back. Separate columns, not one `reason`, so a shipment
    // that was cancelled and later returned cannot overwrite its own history.
    cancelReason: text('cancel_reason'),
    returnReason: text('return_reason'),
    note: text('note'),

    // One timestamp per transition, and the member who made it. `SET NULL` on the member so a
    // departed employee does not take the dispatch record with them — the same pattern
    // `po_pi_agreements` uses for its four actors.
    readyAt: timestamp('ready_at', { withTimezone: true }),
    dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
    expectedDeliveryAt: timestamp('expected_delivery_at', { withTimezone: true }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    receivedAt: timestamp('received_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    returnedAt: timestamp('returned_at', { withTimezone: true }),

    // When a carrier feed was last applied — how a poller knows what to refresh.
    lastTrackedAt: timestamp('last_tracked_at', { withTimezone: true }),

    /**
     * These record WHO RECORDED a transition, never who physically carried the goods — the
     * carrier is `carrier` + `tracking_number`.
     *
     *   - a carrier feed marked it (a Delhivery / Blue Dart webhook or a poll) — no person
     *     acted, the column stays null, and the matching `shipment_events` row carries
     *     `source = 'carrier'` with a null actor;
     *   - a person marked it (the vendor for a carrier with no integration, the customer at
     *     inspection) — their membership.
     *
     * The same idiom `inventory_item_events.created_by_membership_id` uses for stock that
     * arrives on its own. `received_by_membership_id` would likewise be null only if
     * auto-receive after N days is ever added.
     */

    // from the vendor side actions, who did what
    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    dispatchedByMembershipId: uuid('dispatched_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    deliveredByMembershipId: uuid('delivered_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),

    // The customer inspected it and marked it received
    receivedByMembershipId: uuid('received_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    // Cancelling is the one destructive act on this table — it voids the consignment and
    // releases its allocation back to what is left to ship — so it carries its own actor
    // beside `cancel_reason` rather than being dug out of the events.
    //
    // There is deliberately NO `returned_by`: a return is reported, not decided. The carrier
    // RTOs it and the vendor only confirms, so the `shipment_events` row (source `carrier` or
    // `vendor`) already says who or what reported it, and a column would add a second place
    // to look with nothing extra in it.
    cancelledByMembershipId: uuid('cancelled_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // The three denormalized columns must describe THIS order. Without it a shipment could
    // claim another customer's project or another vendor as its seller, and the vendor inbox
    // would hand it to the wrong org.
    foreignKey({
      columns: [t.orderId, t.orgId, t.sellerOrgId],
      foreignColumns: [orders.id, orders.orgId, orders.sellerOrgId],
      name: 'shipments_order_fk',
    }).onDelete('restrict'),
    // Redundant as a key — `id` is unique alone — and that is the point: `inwards` keeps its
    // own copy of the receiving org and the sending vendor and points a COMPOSITE FK at this
    // triple, so a receipt cannot claim a buyer or a seller its consignment does not have.
    // Same trick as `uq_order_items_id_order` and `uq_inventory_items_id_org`.
    unique('uq_shipments_id_org_seller').on(t.id, t.orgId, t.sellerOrgId),
    // Same reason, second pair: `inwards` also copies `order_id`, so it needs a target proving
    // the receipt's order is the one its consignment actually shipped against. Kept as its own
    // key rather than widening the triple above, because a composite FK stops being checked the
    // moment ANY of its columns is null — two narrow FKs each keep working when the other's
    // columns are missing, where one wide FK would silently lapse entirely.
    unique('uq_shipments_id_order').on(t.id, t.orderId),
    index('idx_shipments_order').on(t.orderId),
    index('idx_shipments_project').on(t.projectId),
    // The vendor's dispatch inbox: "what do I still have to send", newest first.
    index('idx_shipments_seller_status').on(t.sellerOrgId, t.status),
    // The customer's tracking board.
    index('idx_shipments_org_status').on(t.orgId, t.status),
    // The poller's queue: only what is actually moving, so the index stays small as
    // delivered consignments accumulate.
    index('idx_shipments_tracking_active')
      .on(t.trackingStatus, t.lastTrackedAt)
      .where(sql`${t.status} = 'dispatched'`),
  ],
);

/**
 * shipment_items — how much of one order line travels in one consignment.
 *
 * This is the allocation, and it is the ONLY place that says what has shipped. The invariant
 * it serves (docs/28 §5.7) spans rows and therefore cannot be a CHECK:
 *
 *     Σ quantity over live shipments  +  order_items.cancelled_quantity  ≤  order_items.quantity
 *
 * so the shipment transaction locks the affected `order_items` rows before summing.
 * Replacements are the one exception: a row carrying `replacement_of_shipment_item_id` is
 * re-shipping a quantity that was already allocated and then rejected, so counting it again
 * would make re-shipment impossible (docs/28 D9).
 *
 * `shipped_mpn` and the traceability columns record what ACTUALLY arrived. An approved
 * alternate can differ from the part that was ordered, and for electronics the date code, lot
 * and packaging are what an incoming-quality check is done against — they belong to the
 * consignment, not to the order line.
 */
export const shipmentItems = pgTable(
  'shipment_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shipmentId: uuid('shipment_id')
      .notNull()
      .references(() => shipments.id, { onDelete: 'cascade' }),

    orderItemId: uuid('order_item_id').notNull(),
    // Carried so the composite FK below can prove the line belongs to the shipment's own
    // order. Redundant with `shipments.order_id` by design: a plain FK to `order_items` would
    // happily accept a line from a different order entirely.
    orderId: uuid('order_id').notNull(),

    quantity: integer('quantity').notNull(),

    // What actually shipped, as opposed to what was ordered.
    // will be null if the order item is not a part (e.g. fab, assembly, box build etc.)
    shippedMpn: text('shipped_mpn'),
    manufacturer: text('manufacturer'),
    /**
     * The manufacturer's "when was this made" marking, printed on the part and on the reel
     * label — usually YYWW (`2531` = 2025, week 31).
     *
     * It lives on the CONSIGNMENT, not on the order line, because it describes the reel that
     * actually arrived: the same MPN turns up with a different date code in the next
     * consignment. Three things depend on it, and all three are reasons a customer rejects at
     * inspection (D9):
     *
     *   - AGE — solderability degrades, and moisture-sensitive parts have shelf lives.
     *     Purchase terms routinely say "date code not older than 12-24 months".
     *   - COUNTERFEITS — mismatched, impossible or sanded-off date codes across one reel are
     *     the classic tell.
     *   - TRACEABILITY — when a batch is recalled or fails in the field, this is what says
     *     which units are affected.
     *
     * TEXT with no format CHECK on purpose. YYWW is the common case, not the only one: YYWWD,
     * YWW, `25W31` and manufacturer-specific schemes all occur, and distributors pass the
     * marking through as printed. A constraint would refuse a legitimate reel and block
     * receiving over a label. Zod bounds it at the boundary (trimmed, 1-16 chars); reading it
     * as a week for display ("week 31 of 2025", age in months) is a UI concern, and stays a
     * best-effort parse of a string we do not control.
     */
    dateCode: text('date_code'),

    /**
     * The VENDOR's own lot/batch reference for what they picked — their number, in their scheme.
     * It identifies the consignment inside the seller's records, and it is what a claim against
     * the seller quotes.
     */
    lotNumber: text('lot_number'),

    /**
     * The MANUFACTURER's lot, as printed on the reel or the bag.
     *
     * A different fact from `lot_number` above, and the reason both exist: when a part fails in
     * the field or the manufacturer issues a recall, the recall names THEIR lot, not the
     * distributor's or the vendor's. A chain that records only the seller's reference cannot
     * answer "is any of our stock affected" without going back to the vendor and asking.
     *
     * Captured HERE, at dispatch, and not at the gate: dispatch is the one moment somebody is
     * holding the reel with the label in front of them and has a reason to read it. The buyer's
     * gate sees the same label later, but by then the vendor has already committed to what they
     * claim they sent — which is precisely what makes a mismatch detectable. `grn_lines` keeps
     * its own column for what the gate reads, so the two remain separate claims that can be
     * compared rather than one overwriting the other.
     *
     * Optional, like its neighbours: a board, a built product or a service line has no
     * manufacturer lot, and a vendor may not have it to hand.
     */
    manufacturerLotNumber: text('manufacturer_lot_number'),

    countryOfOrigin: text('country_of_origin'),
    packaging: text('packaging'),

    /**
     * Filled by the customer at inspection, together or not at all.
     *
     * `received` and `accepted` look alike and are not: they separate two failures with
     * different culprits and different remedies.
     *
     *   - `received_qty` < `quantity` — fewer boxes arrived than left. Lost or destroyed IN
     *     TRANSIT, so it is a carrier claim, and the vendor still owes that quantity.
     *   - `accepted_qty` < `received_qty` — they arrived and failed incoming QC (wrong date
     *     code, bent pins, suspect parts). That is the VENDOR's, and D9 says they re-ship.
     *
     * Collapse the two and a short delivery becomes indistinguishable from a quality
     * rejection — the vendor gets chased for parts a carrier lost, and the claim is never
     * filed. For electronics that is not a rare case: a reel can go missing in transit and a
     * different reel can arrive with a date code the build refuses.
     *
     * `rejected_qty` is the one that is strictly derivable (`received − accepted`). It is
     * stored anyway because it is what `rejection_reason` and the D9 resolution hang off, and
     * the CHECK below keeps it from drifting.
     */
    receivedQty: integer('received_qty'),
    acceptedQty: integer('accepted_qty'),
    rejectedQty: integer('rejected_qty'),
    rejectionReason: text('rejection_reason'),

    /**
     * What happens to a rejected quantity (D9). v1 re-ships, so the states that matter are
     * `pending_replacement` and `replaced`; `pending_credit` is where a quantity waits when
     * the vendor cannot re-ship, until refunds and credit notes exist (Phase 5). NULL while
     * nothing was rejected — the ordinary case.
     */
    resolution: shipmentItemResolution('resolution'),
    // The rejected line this one re-ships against — a self-reference, so the pair is readable
    // from either end.
    //
    // RESTRICT, not SET NULL: this pointer is what keeps the replacement OUT of the §5.7 sum.
    // Null it and the row becomes indistinguishable from an ordinary allocation, silently
    // re-entering the ceiling and over-counting what was shipped against the order line — the
    // one invariant this table exists to hold. CASCADE is worse still: it would delete a
    // consignment that was actually delivered. Deleting the original is therefore refused;
    // a consignment that should not have existed is `cancelled`, which is what releases its
    // allocation without destroying the history.
    replacementOfShipmentItemId: uuid('replacement_of_shipment_item_id').references(
      (): AnyPgColumn => shipmentItems.id,
      { onDelete: 'restrict' },
    ),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // One row per line per consignment: two rows for the same line are one allocation
    // described twice, with two quantities to reconcile.
    unique('uq_shipment_items_shipment_line').on(t.shipmentId, t.orderItemId),
    // Redundant as a key, and deliberate: `inward_lines` copies both ids so a composite FK can
    // prove a received line points at a dispatched line of the SAME consignment, rather than any
    // shipment line in the database. Same trick as `uq_order_items_id_order` above it.
    unique('uq_shipment_items_id_shipment').on(t.id, t.shipmentId),
    // The line must belong to the shipment's order. Points at `uq_order_items_id_order`.
    foreignKey({
      columns: [t.orderItemId, t.orderId],
      foreignColumns: [orderItems.id, orderItems.orderId],
      name: 'shipment_items_order_item_fk',
    }).onDelete('restrict'),
    index('idx_shipment_items_shipment').on(t.shipmentId),
    // "How much of this line has shipped" — the sum behind every derived quantity.
    index('idx_shipment_items_order_item').on(t.orderItemId),
    check('shipment_items_quantity_positive', sql`${t.quantity} > 0`),

    // The three stages a consignment line passes through, and nothing in between:
    //
    //   nothing yet   — all three NULL. Dispatched, not yet counted.
    //   counted       — `received_qty` alone. The buyer's gate counted the cartons and the
    //                   receipt was verified; what is good and what is not is not yet known.
    //   inspected     — all three, with accepted + rejected = received.
    //
    // The middle stage is why this is not simply all-or-nothing. Counting and inspecting are
    // different acts, by different people, days apart: the gate counts on the dock, quality
    // dispositions afterwards. Demanding a verdict at the moment of counting would mean either
    // inventing one or telling the vendor nothing until inspection finished — and "your
    // consignment arrived, 980 of 1,000 counted" is exactly what a vendor needs first.
    //
    // A verdict without a count stays impossible, and so does half a verdict: accepted and
    // rejected are all-or-nothing together, because one without the other says nothing about
    // what happened to the rest.
    check(
      'shipment_items_inspection_consistent',
      sql`(${t.receivedQty} IS NULL AND ${t.acceptedQty} IS NULL AND ${t.rejectedQty} IS NULL)
          OR (${t.receivedQty} IS NOT NULL AND ${t.acceptedQty} IS NULL AND ${t.rejectedQty} IS NULL
              AND ${t.receivedQty} >= 0 AND ${t.receivedQty} <= ${t.quantity})
          OR (${t.receivedQty} IS NOT NULL AND ${t.acceptedQty} IS NOT NULL AND ${t.rejectedQty} IS NOT NULL
              AND ${t.receivedQty} >= 0 AND ${t.acceptedQty} >= 0 AND ${t.rejectedQty} >= 0
              AND ${t.acceptedQty} + ${t.rejectedQty} = ${t.receivedQty}
              AND ${t.receivedQty} <= ${t.quantity})`,
    ),
  ],
);

/**
 * shipment_events — the append-only timeline of one consignment.
 *
 * Every lifecycle transition writes one in the same transaction as the change, and every
 * carrier scan adds one. `code` is TEXT with an open vocabulary for the same reason
 * `payment_events.event_type` and `inventory_item_events.event_type` are: which milestones are
 * worth recording is decided by carriers, not by us, and a pg enum would make each new one a
 * migration. Zod validates the accepted set at the boundary.
 *
 * `external_event_id` is what makes carrier ingestion safe to repeat: a redelivered webhook
 * and an overlapping poll both carry the provider's own id, and the unique below turns the
 * second insert into a no-op. It is the `payment_events.dedupe_key` idea, scoped per shipment
 * because two carriers can hand out the same scan id.
 *
 * `occurred_at` (when it happened, per the carrier) is separate from `created_at` (when we
 * learned of it): scans arrive late and out of order, and the tracking status must follow the
 * newest EVENT, not the newest insert.
 */
export const shipmentEvents = pgTable(
  'shipment_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shipmentId: uuid('shipment_id')
      .notNull()
      .references(() => shipments.id, { onDelete: 'cascade' }),

    code: text('code').notNull(), // 'dispatched', 'in_transit', 'delivery_attempted', …
    source: shipmentEventSource('source').notNull(),
    description: text('description').notNull(),
    location: text('location'),

    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    // When WE learned of it — the row's creation instant, and never written by hand. Named
    // `created_at` like every other table rather than `created_at`: it is the conventional
    // column, and the pairing that matters is stated by `occurred_at` beside it.
    //
    // Note it is `now()`, which in Postgres is TRANSACTION START, so every event written by one
    // request shares it to the millisecond. Order a timeline by `occurred_at`, not by this.
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),

    // NULL for carrier and system events — the same idiom `inventory_item_events` uses to tell
    // a person's entry from an automatic one.
    actorMembershipId: uuid('actor_membership_id').references(() => memberships.id, {
      onDelete: 'set null',
    }),

    externalEventId: text('external_event_id'),
    rawPayload: jsonb('raw_payload'),
  },
  (t) => [
    // NULLs are distinct in a unique index, so vendor-entered events (no external id) never
    // collide with each other — only real provider ids are deduplicated.
    unique('uq_shipment_events_external').on(t.shipmentId, t.source, t.externalEventId),
    // The timeline read: one shipment, newest first.
    index('idx_shipment_events_shipment').on(t.shipmentId, t.occurredAt),
  ],
);

/**
 * NOT HERE YET: `shipment_documents` — which file (packing list, CoC, test report, proof of
 * delivery) belongs to which consignment. Deferred to the next phase (docs/28 D15).
 *
 * Nothing in v1 needs it: the one legally required field is `e_way_bill_number` above, the tax
 * invoice is Phase 5 (D1), and proof of delivery arrives with tracking in Phase 3b. Until then a
 * vendor's paperwork reaches the customer as an ordinary project document share (docs/26) —
 * visible, just not pinned to a consignment.
 *
 * It is purely additive when it lands — a join table plus V14/V15, no change to anything here —
 * which is exactly why it is not worth shipping a dead table in the first migration.
 */

export type ShipmentRow = typeof shipments.$inferSelect;
export type ShipmentItemRow = typeof shipmentItems.$inferSelect;
export type ShipmentEventRow = typeof shipmentEvents.$inferSelect;
