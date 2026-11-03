import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import {
  deliveryChallanPurpose,
  shipmentDocumentKind,
  shipmentDocumentSource,
  shipmentEventSource,
  shipmentItemResolution,
  shipmentStatus,
  shipmentTrackingStatus,
  shipmentTransportMode,
  shipmentType,
} from './enums.js';
import { documents } from './documents.js';
import { memberships, organizations } from './identity.js';
import { orderItems, orders } from './orders.js';
import type { QuotePackagingSnapshot } from './packaging.js';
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

    /**
     * The challan's TYPE and its printed note, moved off `delivery_challans` (docs/46 decision
     * 10). One consignment, one challan intent, read beside `ship_to` / `ship_from`.
     *
     * `challan_purpose` is printed as "Challan Type" and is the field an auditor reads first:
     * why goods are on a truck when nobody has bought them. It cannot be derived — five samples
     * for testing and five thousand against a purchase order are identical in the data, and the
     * difference is intent.
     *
     * `challan_notes` carries "NOT FOR SALE, FOR SAMPLE TESTING ONLY" and the like. Load-bearing
     * rather than decorative: it is what a non-sale movement relies on, which is exactly the
     * movement that carries no value on the paper at all.
     *
     * KNOWN CONSEQUENCE, ACCEPTED: the void trail lives on `shipment_documents` while these live
     * here, so a cancelled challan's ROW survives but its purpose and notes do not — the
     * consignment carries only the latest. Reissuing `job_work` as `supply` leaves no record that
     * the voided one said `job_work`. The rendered PDF of the voided challan still says it, which
     * is the record that matters; the database's account is lossy here by choice.
     *
     * Nullable: a consignment that has never had a challan has no intent to state.
     */
    challanPurpose: deliveryChallanPurpose('challan_purpose'),
    challanNotes: text('challan_notes'),

    /**
     * SUPERSEDED by `box_count` / `total_weight_kg` (docs/46). Still here only so the pods of
     * the previous release keep reading it through the rollout; migration B drops it.
     *
     * { count, totalWeightKg, boxes: [{ lengthCm, widthCm, heightCm, weightKg }] } — jsonb
     * because a consignment's packing list was descriptive, and nothing queried inside it. The
     * label queries inside it, so that reason expired.
     */
    packages: jsonb('packages'),

    /**
     * How many boxes this consignment is, and what the lot weighs.
     *
     * Two plain columns rather than the jsonb above, because once per-box dimensions are gone
     * the content IS one number and one weight. The jsonb held the same fact twice (`count` and
     * `boxes.length`) with nothing making them agree; with no array left to contradict a count,
     * the inconsistency is unrepresentable rather than merely checked.
     *
     * NOT NULL DEFAULT 1 is what lets the shipping label print `Box n of N` for every
     * consignment — there is no shipment without an N — and is also why `PACKAGES_REQUIRED` at
     * the `ready` transition could go.
     *
     * Deliberately NO per-box weight, even a nullable one: it would rebuild the contradiction
     * this replaced. When per-box data is genuinely wanted it becomes a `shipment_packages`
     * child table, and both of these become derived (COUNT(*), SUM(weight_kg)).
     */
    boxCount: integer('box_count').notNull().default(1),
    // The CONSIGNMENT's weight, printed on every box so one box tells a reader the whole.
    // Nullable: carriers charge by it and an LR records it, but it is not always known when the
    // consignment is planned.
    totalWeightKg: numeric('total_weight_kg', { precision: 12, scale: 3 }),

    /**
     * Whether the goods leave the country, and how they travel (docs/46 decision 6, ticket
     * item 3).
     *
     * `shipment_type` is NOT NULL with a default because every existing consignment genuinely
     * is domestic — the backfill is a fact rather than a guess. It is a DECLARATION the vendor
     * confirms rather than `shipTo.country !== shipFrom.country`, which international changes
     * the required documents on and which a customs officer may act on.
     *
     * `transport_mode` is nullable for the same reason the carrier fields are: it is often
     * unknown until the carrier is booked.
     */
    shipmentType: shipmentType('shipment_type').notNull().default('national'),
    transportMode: shipmentTransportMode('transport_mode'),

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
    /*
     * The SELLER half of the pair above, on its own.
     *
     * A composite FK can only point at a unique key that matches it column for column, and the
     * three-column one above cannot serve a child table that knows the seller but not the buyer
     * — which is every document the seller issues (`delivery_challans`, `shipment_documents`).
     * `id` alone is already unique, so this adds no constraint on the data; it exists to BE the
     * target, exactly as `uq_documents_id_org` does.
     */
    unique('uq_shipments_id_seller').on(t.id, t.sellerOrgId),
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
    // A consignment of zero boxes is not a consignment, and the shipping label renders
    // `1..box_count` — so a non-positive count would produce a PDF with no pages.
    check('shipments_box_count_positive', sql`${t.boxCount} > 0`),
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
 * `shipped_mpn_or_name` and the traceability columns record what ACTUALLY arrived. An approved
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

    /*
     * What actually shipped, as opposed to what was ordered — an MPN where the thing has one,
     * its name where it does not.
     *
     * Named for both because both are real answers. A sourcing line ships a part and the answer
     * is a manufacturer part number; an assembly or a box build ships a product and the answer
     * is its name or model. Either way the question is the same one: the vendor may have
     * shipped something other than what the line was ordered as, and this is where they say so.
     *
     * It was `shipped_mpn`, with a comment claiming it would be null for anything but a part.
     * It never was — the field was offered on every line, so people filled it — and the name
     * made every non-sourcing value look like a mistake rather than the product name it was.
     *
     * Still nullable, and still not what identifies a BOARD: `inward.dispatch.ts` forces a pcb
     * line's `mpn` to null regardless, because a board's identity is its description.
     */
    shippedMpnOrName: text('shipped_mpn_or_name'),
    manufacturer: text('manufacturer'),

    /**
     * The SELLER's own code for this part, in their catalogue — their SKU, not ours and not the
     * manufacturer's.
     *
     * Three codes can name one line and only two existed. `shipped_mpn_or_name` is the manufacturer's,
     * and the buyer's internal code (`materials.material_code`) is the buyer's. Neither is what
     * the vendor prints on the box: a distributor picks by their own number, so that is what the
     * label and the packing list carry, and a receiver holding the box has nothing to match it
     * against.
     *
     * Captured at dispatch for the reason `manufacturer_lot_number` is — the vendor is the one
     * who knows it, and recording their claim before the goods move is what makes a mismatch at
     * the gate detectable rather than a silent correction.
     *
     * Free text, deliberately: it is the seller's scheme, we do not control its shape, and
     * the same vendor legitimately ships one part under two SKUs. No uniqueness, no master
     * table, nothing generated — this records what they called it, nothing more.
     *
     * Optional like its neighbours: a board, a built product or a service line has no SKU, and
     * a vendor may simply not supply one.
     */
    supplierPartNumber: text('supplier_part_number'),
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
    manufacturerLotCode: text('manufacturer_lot_number'),

    countryOfOrigin: text('country_of_origin'),

    /**
     * The form this consignment is actually packed in, frozen from `global_packagings`.
     *
     * On the CONSIGNMENT rather than only on the order line because the two legitimately
     * differ: a reel was ordered and the vendor ships the balance as cut tape, or splits one
     * line across a reel and a partial reel. The order says what was bought; this says what
     * turned up, which is what incoming QC inspects and what the receiver books into stock.
     *
     * It was free text with no field on the dispatch form, so it was null on 177 of 186 rows
     * and the nine that were filled held 'cut_tape' and 'Reel' — two spellings of two forms
     * that the catalogue already names. A snapshot of a catalogue row instead: the dispatcher
     * picks, the value prefills from `order_items.packaging` where the order knew one, and a
     * receiver can match it against the form on the GRN line rather than against prose.
     */
    packaging: jsonb('packaging').$type<QuotePackagingSnapshot>(),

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
 * `delivery_challans` — the one dispatch document we ISSUE rather than receive (docs/40).
 *
 * It stores only what exists nowhere else. The instinct is to freeze a copy of everything the
 * paper prints so the document can never change, and that instinct is right for a legal
 * document — but the RENDERED PDF is already the frozen record, and nothing re-renders from
 * data. So the deliver-to block stays on the consignment, the lines stay on `shipment_items`,
 * the place of supply stays on the order, and the issuer's name and tax id stay on the billing
 * profile. What is here is the number, the date, the challan type and the note: four things the
 * act of issuing creates, and that no other table knows.
 *
 * The price of that is a RULE rather than a column: issuing a challan freezes the consignment,
 * because `ship_to`, `ship_from` and the lines are all editable while it is a draft. Without the
 * rule the data behind an issued challan could move under it — the PDF would stay right and the
 * database's account of it would drift. Enforced in the service, not here, because it is about
 * another table's status.
 */
export const deliveryChallans = pgTable(
  'delivery_challans',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // The issuer: the seller org. Not the buyer, who only ever reads this.
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    // RESTRICT, not CASCADE: a numbered document outlives the consignment row it describes.
    shipmentId: uuid('shipment_id')
      .notNull()
      .references(() => shipments.id, { onDelete: 'restrict' }),

    // `EL-DC-26-0001` — org letters, the tag, the financial year's first two digits, the counter.
    // From `allocateDeliveryChallanNumber`; the counter restarts on 1 April.
    challanNumber: text('challan_number').notNull(),
    // lower(trim()) of the above. What per-org uniqueness is actually computed from, so a later
    // change to how the number is composed cannot disagree with the keys already stored.
    challanNumberKey: text('challan_number_key').notNull(),
    challanDate: date('challan_date').notNull(),
    /*
     * Printed as "Challan Type". Why goods are on a truck when nobody has bought them, and the
     * field an auditor reads first.
     *
     * It cannot be derived: five samples for testing and five thousand against a purchase order
     * are identical in the data, and the difference is intent.
     */
    purpose: deliveryChallanPurpose('purpose').notNull(),
    /*
     * Printed under the lines — "NOT FOR SALE, FOR SAMPLE TESTING ONLY" and the like.
     *
     * Load-bearing rather than decorative: it is what a non-sale movement relies on, which is
     * exactly the movement that carries no value on the paper at all.
     */
    notes: text('notes'),

    // The rendered PDF. Lazy: the row is written when the number is allocated, the key when the
    // file comes back. A null key means a challan was numbered and never rendered.
    documentKey: text('document_key'),
    documentGeneratedAt: timestamp('document_generated_at', { withTimezone: true }),

    issuedAt: timestamp('issued_at', { withTimezone: true }).notNull().defaultNow(),
    issuedByMembershipId: uuid('issued_by_membership_id').references(
      () => memberships.id,
      {
        onDelete: 'set null',
      },
    ),
    // A numbered document is never deleted — void it and issue another, so the series stays
    // gapless and an auditor can see what happened to 0003.
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelReason: text('cancel_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_delivery_challans_org_number').on(t.orgId, t.challanNumberKey),
    /*
     * One LIVE challan per consignment, not one ever.
     *
     * Partial on purpose: cancel-and-reissue is the only honest way to correct a numbered
     * document, so the voided rows have to be allowed to pile up beside the live one. A plain
     * unique here made the documented correction path fail on its second step.
     */
    uniqueIndex('uq_delivery_challans_live_shipment')
      .on(t.shipmentId)
      .where(sql`${t.cancelledAt} IS NULL`),
    unique('uq_delivery_challans_id_org').on(t.id, t.orgId),
    index('idx_delivery_challans_org_date').on(t.orgId, t.challanDate),
    // The consignment must be one this org is SELLING. Composite, so the tenant cannot be faked
    // by sending another org's shipment id.
    foreignKey({
      columns: [t.shipmentId, t.orgId],
      foreignColumns: [shipments.id, shipments.sellerOrgId],
      name: 'delivery_challans_shipment_fk',
    }).onDelete('restrict'),
    check(
      'delivery_challans_cancel_pair',
      sql`(${t.cancelledAt} IS NULL) = (${t.cancelReason} IS NULL)`,
    ),
  ],
);

/**
 * `shipment_documents` — which paper belongs to which consignment (docs/40).
 *
 * One row per (consignment, kind), mirroring `inward_documents` on the receiving side: the same
 * question, asked from the other end of the same delivery.
 *
 * `doc_number` is the one home for all three numbers — the portal's e-way bill number, the
 * accounting system's invoice number, our own challan number — which is why adding a tax invoice
 * here cost `shipments` no new columns.
 */
export const shipmentDocuments = pgTable(
  'shipment_documents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    shipmentId: uuid('shipment_id')
      .notNull()
      .references(() => shipments.id, { onDelete: 'cascade' }),
    kind: shipmentDocumentKind('kind').notNull(),
    source: shipmentDocumentSource('source').notNull(),

    // The file. RESTRICT because deleting the bytes out from under a dispatched consignment is
    // never what anyone meant.
    documentId: uuid('document_id').references(() => documents.id, {
      onDelete: 'restrict',
    }),
    // Set only on a generated row. Named explicitly rather than as a polymorphic ref_type/ref_id
    // pair: nothing else in this schema links documents polymorphically, and a second generated
    // kind later is one more nullable column.
    deliveryChallanId: uuid('delivery_challan_id').references(() => deliveryChallans.id, {
      onDelete: 'restrict',
    }),

    docNumber: text('doc_number'),
    docDate: date('doc_date'),

    /**
     * The void trail of a numbered document we issued (docs/46 decision 10).
     *
     * Cancelling used to DELETE this row and leave the voided challan behind in
     * `delivery_challans`, so the trail lived only in the table that is now going. Five of the
     * twelve live challans are cancelled, three of those had a rendered PDF that went out, and
     * two consignments have three challans each — cancel-and-reissue is exercised, not
     * theoretical.
     */
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelReason: text('cancel_reason'),

    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      {
        onDelete: 'set null',
      },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    /*
     * One LIVE paper per role, not one ever.
     *
     * Partial, and for the reason `uq_delivery_challans_live_shipment` was: cancel-and-reissue
     * is the only honest correction for a numbered document, so voided rows have to be allowed
     * to pile up beside the live one. The plain unique this replaces is why cancelling had to
     * delete the row at all.
     */
    uniqueIndex('uq_shipment_documents_live_shipment_kind')
      .on(t.shipmentId, t.kind)
      .where(sql`${t.cancelledAt} IS NULL`),
    index('idx_shipment_documents_shipment').on(t.shipmentId),
    // Both tenant guards, exactly as inward_documents has them: the consignment must be ours to
    // sell, and the file ours to attach.
    foreignKey({
      columns: [t.shipmentId, t.orgId],
      foreignColumns: [shipments.id, shipments.sellerOrgId],
      name: 'shipment_documents_shipment_fk',
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.documentId, t.orgId],
      foreignColumns: [documents.id, documents.orgId],
      name: 'shipment_documents_document_fk',
    }).onDelete('restrict'),
    /*
     * An uploaded row IS its file. A generated row is written the moment the document is
     * numbered and gains its file only when the renderer hands one back, so it is allowed to
     * have none.
     *
     * It used to say `generated => delivery_challan_id IS NOT NULL`, which a generated shipping
     * label has no answer for. Deliberately names NO column that migration B2 drops, so the
     * table can lose `delivery_challan_id` without this needing a third rewrite.
     */
    check(
      'shipment_documents_source_shape',
      sql`${t.source} = 'generated' OR ${t.documentId} IS NOT NULL`,
    ),
    /*
     * A generated row is one of the kinds we ISSUE. An e-way bill is numbered by the government
     * portal and a tax invoice by the accounting system, so generating either here would put a
     * second source of truth under a legal number — they can only arrive as a file.
     *
     * Was `kind = 'delivery_challan'`, which made the shipping label — the second thing we
     * actually print — fail the row it needs.
     */
    check(
      'shipment_documents_generated_kind',
      sql`${t.source} = 'uploaded' OR ${t.kind} IN ('delivery_challan', 'shipping_label')`,
    ),
    // A void has a reason and a reason means a void. Neither half is meaningful alone, and the
    // same pair `delivery_challans` carried.
    check(
      'shipment_documents_cancel_pair',
      sql`(${t.cancelledAt} IS NULL) = (${t.cancelReason} IS NULL)`,
    ),
  ],
);

export type DeliveryChallanRow = typeof deliveryChallans.$inferSelect;
export type ShipmentDocumentRow = typeof shipmentDocuments.$inferSelect;
export type ShipmentRow = typeof shipments.$inferSelect;
export type ShipmentItemRow = typeof shipmentItems.$inferSelect;
export type ShipmentEventRow = typeof shipmentEvents.$inferSelect;
