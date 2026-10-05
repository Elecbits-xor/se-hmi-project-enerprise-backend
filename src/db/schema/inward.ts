import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { components } from './components.js';
import { documents } from './documents.js';
import {
  inwardDiscrepancyCategory,
  inwardDiscrepancyStatus,
  inwardDocumentKind,
  inwardKind,
  inwardPackageCondition,
  inwardPhotoKind,
  inwardSource,
  inwardStatus,
  inwardVehicleType,
  materialKind,
  unitOfMeasure,
} from './enums.js';
import { warehouses } from './facilities.js';
import { memberships, organizations } from './identity.js';
import { orderItems, orders } from './orders.js';
import { projects } from './projects.js';
import { shipmentItems, shipments } from './shipments.js';
import {
  DEFAULT_INWARD_DISCREPANCY_STATUS,
  DEFAULT_INWARD_KIND,
  DEFAULT_INWARD_SOURCE,
  DEFAULT_INWARD_STATUS,
} from '../../shared/constants/constants.js';

/**
 * Receiving — the inbound half of the material lifecycle (docs/30).
 *
 * `shipments` records goods leaving a vendor's dock; this records the same goods arriving at
 * the buyer's. They are deliberately two tables rather than more columns on one, because the
 * two docks answer different questions, are driven by different orgs, and move on their own
 * clocks: a consignment can be `delivered` while its receipt is still `in_progress` because
 * the cartons are sitting in quarantine waiting for a store person.
 *
 * The receipt is also where material is NOT yet stock. Per the IQC procedure everything here
 * lives in the quarantine area until it passes inspection, so nothing in this file touches
 * `inventory_item_packagings.stock` — that happens once, at the far end of the chain, when a
 * GRN line passes IQC.
 */

/**
 * inward_number_sequences — the per-org counter behind generated receipt numbers
 * (INW-000001, INW-000002, …).
 *
 * Per-org, NOT a kind in `number_sequences`, and the reason is the same one that put
 * `inventory_part_number_sequences` outside it: that table is global because the platform is
 * the sole SELLER and issues all outbound documents (orders, receipts, shipments). A receipt
 * is the opposite — it is issued by whoever is RECEIVING, which is any org on the platform,
 * so every org numbers its own gate from 1 with no relationship to anyone else's. A global
 * series here would hand one tenant INW-000311 and the next INW-000312, and neither could answer
 * an auditor asking where 000300–000310 went.
 *
 * `org_id` IS the primary key: one series per org, so allocation is a single upsert that both
 * creates the series on first use and bumps it under a row lock. It must run inside the
 * transaction that inserts the receipt, so a rollback releases the number and the series stays
 * gap-free — see inventory.repository.ts for the shape.
 */
export const inwardNumberSequences = pgTable('inward_number_sequences', {
  orgId: uuid('org_id')
    .primaryKey()
    .references(() => organizations.id, { onDelete: 'cascade' }),
  // Last value handed out; allocation bumps then returns it, so numbers start at 1.
  nextValue: bigint('next_value', { mode: 'number' }).notNull().default(0),
  // Per-org so a plant with its own scheme ("GRN-", "ACME-INW-") can have one without a
  // migration. Set on first allocation and left alone afterwards — changing it would make two
  // receipts numbered under different prefixes look unrelated.
  prefix: text('prefix').notNull().default('INW-'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * inwards — one receipt at the gate: one delivery, from one vendor, to one of our docks.
 *
 * CREATED AUTOMATICALLY ON DISPATCH. When the vendor transitions a shipment to `dispatched`
 * the backend writes the matching receipt here with status `expected`, because that is the
 * first moment the contents are actually known — the line quantities, the lot and date code
 * of what was picked, and the AWB to expect it under. Creating it at PO acceptance instead
 * would only restate what was ORDERED and force a guess at how many trucks it will arrive in.
 *
 * A MANUAL receipt is the escape hatch, and it is not an edge case worth designing around
 * later: a truck that turns up with no dispatch record still has to be receivable, or the
 * gate is blocked by the vendor's data entry. Those rows carry `source = 'manual'` so they are
 * auditable as unplanned rather than quietly becoming the normal path.
 *
 * `org_id` is the RECEIVING org and every read here is scoped by it. The arrival columns stay
 * null while status is `expected`, since nothing is known about a truck that has not come yet.
 *
 * Kept deliberately thin for now: the supplier's paperwork (challan number and date, invoice
 * number) and the quarantine bay are NOT columns here. They are recorded on the GRN, which is
 * the document that actually cites them, and adding them later is an additive migration.
 */
export const inwards = pgTable(
  'inwards',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // The receiving org — the buyer. Named `org_id` rather than `buyer_org_id` so it lines up
    // with every other tenant-scoped table's scoping column.
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    /**
     * The sending org. NULLABLE, against docs/30 D1 ("every vendor is registered"), because the
     * gate must never be blocked on onboarding a supplier: a truck from an unregistered local
     * shop still has to be receivable, and a receipt refused is worse than one carrying a text
     * name somebody reconciles later.
     *
     * RESTRICT rather than SET NULL: this column is what attributes a rejection to a supplier,
     * so deleting an org must not silently orphan its quality history.
     */
    vendorOrgId: uuid('vendor_org_id').references(() => organizations.id, {
      onDelete: 'restrict',
    }),
    /**
     * The sender's name as the paperwork records it, and a SNAPSHOT: whatever the sender was
     * called when the goods arrived, not whatever they are called now.
     *
     * Two things write it. For a supplier who is not on the platform it is the only identity
     * there is, and a receipt against a bare name is one whose rejections cannot roll up into
     * supplier quality rating — reconciling it to a real `vendor_org_id` once that supplier is
     * onboarded is the intended follow-up, which is why it is not `notNull` once set. For a
     * dispatch, it is stamped from the selling org alongside its id, so the receipt reads back
     * without a join and a later rename cannot rewrite what a past delivery says. The id
     * remains the identity everything else keys on.
     *
     * The CHECK below therefore requires at least one of the two, not exactly one.
     */
    vendorName: text('vendor_name'),

    /**
     * WHICH OF OUR WAREHOUSES this delivery lands in.
     *
     * Added because stock has to name a place: `stock_positions.bin_id` is NOT NULL, so posting
     * a receipt means resolving a receiving bin, and a bin is reached through a warehouse. The
     * gate previously recorded that goods arrived "at one of our docks" without saying which,
     * which was answerable while stock was one unitless number and is not any more.
     *
     * NULLABLE, for the same reason `vendor_org_id` is: the gate must never be blocked. A truck
     * arrives and is booked in; an org with several sites may not have said which one yet. The
     * posting path is where it becomes required — it refuses with a named error rather than
     * guessing a warehouse, because guessing puts real material in the wrong building.
     *
     * `restrict`, not `set null`: this column is what attributes stock to a site, and losing it
     * would strand every position posted against the receipt.
     */
    warehouseId: uuid('warehouse_id').references(() => warehouses.id, {
      onDelete: 'restrict',
    }),

    /**
     * The consignment this receipt is for. NULLABLE for exactly one reason — a manual receipt
     * raised before (or without) a dispatch record — and it stays patchable so the vendor
     * catching up later can be linked to what the gate already received.
     *
     * RESTRICT: a receipt is the buyer's evidence that goods arrived, so it outranks a delete
     * of the consignment, the same way a consignment outranks a delete of its order.
     */
    shipmentId: uuid('shipment_id').references(() => shipments.id, {
      onDelete: 'restrict',
    }),

    /**
     * The human-readable receipt number the godown actually says out loud — INW-000042.
     *
     * GENERATED by the server, not supplied: allocated from the org's counter above in the
     * same transaction that inserts the row, exactly as `internal_part_number` is. That is what
     * lets the dispatch path create a receipt with no human involved, where a required
     * user-entered field would fail the trigger. No endpoint accepts or edits it, which is what
     * makes it trustworthy as the number written on the carton.
     *
     * Same raw/key split as inventory's part number: `inward_number_key` is
     * normalize(inwardNumber) (trim + lowercase) and carries the uniqueness, which is per-ORG
     * rather than global — two tenants both having an INW-000042 is correct here. The counter
     * only moves forward so nothing can collide today; the key is the backstop for a counter
     * rolled back by a restore, and the shape a prefix change would need.
     */
    /**
     * The consignment's own number — `SHP/2026-27/0035` — copied from the shipment at dispatch.
     *
     * `shipment_id` already points at the row, so this is denormalized on purpose: the number is
     * what appears on the vendor's paperwork and what a gate clerk, a vendor and a buyer say to
     * each other on the phone. Making every screen that shows a receipt join to `shipments` for
     * it, and leaving a receipt unable to name its own consignment in an export or an email, is
     * the cost of not storing it.
     *
     * Null on a receipt raised by hand, which has no consignment.
     */
    shipmentNumber: text('shipment_number'),

    inwardNumber: text('inward_number').notNull(),
    inwardNumberKey: text('inward_number_key').notNull(),

    /**
     * The order the material was bought under — on this platform the order IS the purchase
     * order, so there is no separate `purchase_orders` row to point at.
     *
     * NULLABLE and not derived: on the dispatch path it could be read through `shipment_id`, but
     * a manual receipt has no consignment to read it from, and "received vs ordered" for an
     * offline delivery is exactly the question this column exists to answer. Free issue has no
     * order at all.
     *
     * A PLAIN FK for the same reason as `project_id`: on free issue the order belongs to the
     * SENDING org (it is the customer's box-build order, where we are the seller), so a
     * composite `(order_id, org_id)` would reject the case this is for. The composite FK below
     * covers the part that does matter — that the order and the consignment agree.
     */
    orderId: uuid('order_id').references(() => orders.id, { onDelete: 'restrict' }),

    /**
     * The project this material is for. NULLABLE — an ordinary purchase into stock has no
     * project — but it is what makes free issue traceable: it is how "what has Zomato sent us
     * for this box build" is answerable, and how the IQC verdict finds its way back onto the
     * project screen the sender is watching.
     *
     * A PLAIN FK, deliberately not the composite `(project_id, org_id) → uq_projects_id_org`
     * used elsewhere. On free issue the project belongs to the SENDING org (it is the customer's
     * box build), so requiring it to belong to the receiver would reject exactly the case this
     * column exists for.
     *
     * RESTRICT, not SET NULL: free issue REQUIRES a project (see the CHECK below), so nulling the
     * column on a project delete would only trade a clear FK error for a confusing CHECK
     * violation. A project with material received against it is not deletable, which is the
     * honest rule anyway.
     */
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'restrict' }),

    status: inwardStatus('status').notNull().default(DEFAULT_INWARD_STATUS),
    source: inwardSource('source').notNull().default(DEFAULT_INWARD_SOURCE),
    // Whose material this is, and therefore whether it may become stock once IQC passes. See
    // INWARD_KINDS: free issue is inspected identically and posted nowhere.
    kind: inwardKind('kind').notNull().default(DEFAULT_INWARD_KIND),

    // Copied from `shipments.expected_delivery_at` at creation — what the gate dashboard sorts
    // by, so "what should arrive this week" is a single-table read. Same type as its source: a
    // `date` here would truncate in whatever timezone the server happened to be in.
    expectedDeliveryAt: timestamp('expected_delivery_at', { withTimezone: true }),

    // --- What arrived. Null until the truck is at the door. ---
    // Recorded as found, not validated against the order: a mismatch is a discrepancy for the
    // store to raise, not a reason to refuse the write.
    // When the truck actually turned up, as against `expected_delivery_at` which is what the
    // vendor promised. Both are needed and neither substitutes: the difference between them IS
    // the vendor's on-time-delivery number, and `created_at` cannot stand in because on the
    // dispatch path the row was created days earlier by the trigger.
    arrivedAt: timestamp('arrived_at', { withTimezone: true }),
    vehicleNumber: text('vehicle_number'), // vehicle / LR number
    /*
     * Who and what brought it, as the gate saw them. All nullable: a courier drop has no driver,
     * and the gate must never be blocked on a field the delivery does not have.
     */
    vehicleType: inwardVehicleType('vehicle_type'),
    driverName: text('driver_name'),
    driverPhone: text('driver_phone'),
    // Null until the gate looks; anything but `good` also raises a `damage` discrepancy.
    packageCondition: inwardPackageCondition('package_condition'),
    poNumber: text('po_number'), // Customer PO reference (external or manual)
    challanNumber: text('challan_number'), // Vendor delivery challan / DC number
    challanDate: timestamp('challan_date', { withTimezone: true }), // Date of delivery challan
    // Whether vendor delivery paperwork matches the consignment. False triggers a doc_mismatch discrepancy.
    documentMatched: boolean('document_matched').default(true),

    /**
     * Cartons promised vs cartons counted at the gate — the same expected/actual pair as the
     * dates above, and the one discrepancy that can be caught BEFORE anything is opened. Two
     * columns rather than one because a shortfall is only visible as a difference: collapsing
     * them would leave nobody able to say whether 4 cartons was short or was always the plan.
     *
     * Kept on the header rather than pushed down to `inward_lines` like piece counts, because a
     * carton is a packing unit, not a part — one carton routinely holds several lines, and a
     * line's pieces can span two.
     */
    expectedCartonCount: integer('expected_carton_count'),
    receivedCartonCount: integer('received_carton_count'),
    remarks: text('remarks'),

    // Why a receipt was voided — a truck turned away, a duplicate raised at the gate, a dispatch
    // the vendor cancelled. Free text: the reasons are operational rather than a set the code
    // branches on, and forcing them into an enum on day one only teaches people to pick 'other'.
    cancellationReason: text('cancellation_reason'),

    /*
     * Who declared the receipt checked, and when.
     *
     * NOTHING WRITES THESE TODAY. The verify endpoint they existed for is gone: counting a carton
     * onto a GRN is now the assertion that the receipt was checked, so a separate step asserting
     * it again said nothing the document did not already say. Kept rather than dropped because
     * rows written before that change still carry real stamps, and because a second-person check
     * is the kind of requirement that comes back.
     */
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    verifiedByMembershipId: uuid('verified_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),

    /**
     * WHO raised the receipt, and the discriminator between the two entry paths: NULL means
     * the dispatch trigger created it with no human author, a membership means a person did it
     * by hand at the gate. The same idiom `inventory_item_events.created_by_membership_id` and
     * `shipment_events.actor_membership_id` use.
     *
     * It does not make `source` redundant — this says who, `source` says planned or not, and
     * the two come apart the moment a manual receipt is linked to a consignment afterwards.
     */
    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // The two denormalized org columns must describe THIS consignment. Without it a receipt
    // could name another company as the sender — and the supplier quality report is built on
    // that column. Unenforced when `shipment_id` is null, which is the manual path and
    // exactly the case where there is nothing to check it against.
    foreignKey({
      columns: [t.shipmentId, t.orgId, t.vendorOrgId],
      foreignColumns: [shipments.id, shipments.orgId, shipments.sellerOrgId],
      name: 'inwards_shipment_fk',
    }).onDelete('restrict'),
    // And the order copy must be the order that consignment shipped against. Its own FK rather
    // than a fourth column on the one above: MATCH SIMPLE lapses a composite FK entirely as soon
    // as any column is null, so keeping the pairs separate means a receipt missing `order_id`
    // still has its vendor checked, and one missing `vendor_org_id` still has its order checked.
    foreignKey({
      columns: [t.shipmentId, t.orderId],
      foreignColumns: [shipments.id, shipments.orderId],
      name: 'inwards_shipment_order_fk',
    }).onDelete('restrict'),

    // Per-org, not global: the receipt number is this org's own document, so the tenant is
    // part of the key.
    unique('uq_inwards_org_number').on(t.orgId, t.inwardNumberKey),
    // One receipt per consignment. NULLs are distinct in a unique index, so this constrains
    // the dispatch path without limiting how many manual receipts an org can raise.
    unique('uq_inwards_shipment').on(t.shipmentId),
    // Redundant as a key, and that is the point: `inward_lines` keeps its own copy of org_id
    // and points a composite FK at this pair, making the copy unfalsifiable rather than
    // conventional. Same trick as `uq_inventory_items_id_org`.
    unique('uq_inwards_id_org').on(t.id, t.orgId),
    // Two more of the same, for the two links a line copies down: they let `inward_lines` prove
    // its `shipment_id` / `order_id` are the receipt's own, which is the first half of proving
    // its `shipment_item_id` / `order_item_id` belong to this delivery at all.
    unique('uq_inwards_id_shipment').on(t.id, t.shipmentId),
    unique('uq_inwards_id_order').on(t.id, t.orderId),

    // The gate dashboard and the store worklist: this org's receipts in a given state.
    index('idx_inwards_org_status').on(t.orgId, t.status),
    // "What is due this week" — the arrivals board.
    index('idx_inwards_org_expected_delivery').on(t.orgId, t.expectedDeliveryAt),
    // "Everything we have ever received from this vendor" — the supplier history view, and
    // the join the rejection-rate report starts from.
    index('idx_inwards_vendor').on(t.vendorOrgId),
    // "Everything received against this PO" — how a buyer closes an order out.
    index('idx_inwards_order').on(t.orderId),
    // "Everything received against this box build" — the free-issue trail, read from the project
    // screen rather than from the gate.
    index('idx_inwards_project').on(t.projectId),

    // A receipt the dispatch trigger created must name the consignment it came from; only a
    // manual one is allowed to float free.
    check(
      'inwards_dispatch_has_shipment',
      sql`${t.source} = 'manual' OR ${t.shipmentId} IS NOT NULL`,
    ),
    // A dispatch-created receipt has no human author, by definition — the trigger raised it.
    // Without this, a NULL author is merely missing data; with it, NULL positively MEANS the
    // system acted, which is what the append-only event tables already rely on.
    //
    // Deliberately one-directional: the converse (`manual` implies an author) is NOT enforced,
    // because a backfill or an import has no membership to record and refusing it would push
    // those rows to invent one.
    check(
      'inwards_dispatch_has_no_author',
      sql`${t.source} = 'manual' OR ${t.createdByMembershipId} IS NULL`,
    ),
    // A receipt must always say who it came from — an org where the supplier is on the platform,
    // a bare name where it is not. Without this, `vendor_org_id` going nullable would allow a
    // receipt from nobody at all.
    check(
      'inwards_has_sender',
      sql`${t.vendorOrgId} IS NOT NULL OR ${t.vendorName} IS NOT NULL`,
    ),
    // The composite FK above is MATCH SIMPLE: it stops checking the moment ANY of its columns is
    // null, so a receipt with a shipment but no vendor org would silently escape it. Tying the
    // two together keeps that FK in force wherever there is a consignment to check against.
    check(
      'inwards_shipment_requires_vendor_org',
      sql`${t.shipmentId} IS NULL OR ${t.vendorOrgId} IS NOT NULL`,
    ),
    // A reason only means anything on a voided receipt. Without this it drifts into a second
    // remarks field and stops being reportable, which is the only thing it is for.
    check(
      'inwards_cancellation_reason_requires_cancelled',
      sql`${t.cancellationReason} IS NULL OR ${t.status} = 'cancelled'`,
    ),
    // Counts are counts. Zero is legal — a truck can arrive with the paperwork and none of the
    // goods, and that is a discrepancy worth recording rather than a write worth refusing.
    check(
      'inwards_carton_counts_non_negative',
      sql`(${t.expectedCartonCount} IS NULL OR ${t.expectedCartonCount} >= 0)
          AND (${t.receivedCartonCount} IS NULL OR ${t.receivedCartonCount} >= 0)`,
    ),
    // Free issue is material sent in against a project; there is nothing else it could be for,
    // and without the link the sender has no screen the IQC verdict can appear on.
    check(
      'inwards_free_issue_has_project',
      sql`${t.kind} <> 'free_issue' OR ${t.projectId} IS NOT NULL`,
    ),
  ],
);

export type InwardRow = typeof inwards.$inferSelect;

/**
 * inward_lines — one row per distinct thing counted in a receipt: what was expected against it,
 * and what was actually there.
 *
 * WHAT THIS TABLE ANSWERS is one question only: how much of each part came through the door. It
 * is a COUNT, and everything that is a judgement about the material has been kept out of it.
 *
 * So NOT HERE, and each for the same reason:
 *
 *   - Accepted and rejected quantities. The verdict belongs to IQC and is recorded on the GRN
 *     line, because the two are separated by a sampling plan, an inspector and often a day — and
 *     because a rejection has a resolution (re-ship, credit, deviation) that a receiving record
 *     has no business owning. The `received_qty`/`accepted_qty` pair already on `shipment_items`
 *     becomes a PROJECTION written from this chain so the vendor can see the outcome on their own
 *     dock; it is not a second source of truth, and nothing should read it as one.
 *   - Lot number, date code, country of origin, expiry, PACKAGING. Traceability and physical form
 *     are recorded where they are ACTED ON: the lot is what IQC inspects and what posting scopes,
 *     so they belong to the GRN line alongside the `inventory_item_id` they resolve to. On the
 *     dispatch path nothing is lost by leaving them out — `shipment_items` already carries the
 *     vendor's declared date code, lot and packaging, one join from `shipment_item_id`, and a gate
 *     that has not opened the carton is in no position to correct them anyway.
 *
 * WHICH MAKES THIS TABLE KIND-NEUTRAL, and that is now a property worth defending rather than an
 * accident. Every column here means the same thing for a reel of resistors and for a panel of bare
 * boards, so a new `material_kind` costs ZERO columns. `packaging` was the last one that did not
 * hold: `component_packaging` is `tape_and_reel`/`tray`/`tube`, which is meaningless for a board
 * that arrives vacuum-sealed in a bag, and its own doc block says a component's form must not be
 * merged with how a finished assembly is boxed. A column whose legal values depend on the kind
 * belongs on the GRN line, where a CHECK can tie the two together per row.
 *
 * That is also the answer to "should components and PCBs get separate tables": no, because after
 * the above there is nothing left to separate. Splitting would duplicate all five FK chains and
 * both quantity columns to gain nothing, break `unique(inward_id, line_no)` — which cannot span
 * two tables, so one receipt would print two "line 1"s — and force every downstream table (GRN,
 * IQC, quality events) to split with it or carry a nullable FK per kind.
 *
 * The consequence to know: with no lot column, ONE ROW PER DISPATCHED LINE is all this table
 * distinguishes. Two reels of the same part from two lots are one row of, say, 10,000 here, and
 * the split into per-lot rows happens downstream at the GRN where somebody has actually read the
 * labels. Lines are still addressed by `line_no` rather than by part, because a manual receipt
 * has no dispatched line to key on and a gate may legitimately count the same part twice.
 *
 * The three cases it has to survive, all of which fall out of the nullability rather than needing
 * a flag:
 *
 *   - EXPECTED AND ARRIVED — both quantities set. The ordinary line.
 *   - EXPECTED, NOTHING CAME — `received_qty = 0`. A short delivery, and per `shipment_items`'
 *     reasoning that is a CARRIER problem the vendor still owes against, so it must be recordable
 *     rather than deleted.
 *   - ARRIVED UNEXPECTED — `expected_qty` and `shipment_item_id` both NULL on an otherwise
 *     planned receipt. A vendor packed something extra, or an unregistered supplier's carton has
 *     a part nobody listed. The gate records it; reconciling it is somebody else's afternoon.
 */
export const inwardLines = pgTable(
  'inward_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // CASCADE, unlike every other FK in this file: a line has no meaning apart from its receipt,
    // so it is a part of that row rather than a reference to it.
    inwardId: uuid('inward_id')
      .notNull()
      .references(() => inwards.id, { onDelete: 'cascade' }),
    // Carried so a line can be scoped without joining the header, and so the GRN and IQC rows
    // below it have an `(id, org_id)` pair to point their own copies at. FK-checked against the
    // receipt, so it is proven rather than asserted.
    orgId: uuid('org_id').notNull(),

    /**
     * The line's position on the receipt — 1, 2, 3. Not decoration: it is how a person names a
     * line out loud ("line 4 is short"), and there is no natural key to use instead. The part
     * cannot serve as one, because a gate counting a split delivery may legitimately write the
     * same part twice, and on a manual receipt there is no dispatched line to key on at all.
     */
    lineNo: integer('line_no').notNull(),

    // --- Where the expectation came from. NULL on an unplanned line. ---
    // Both ids are copied so the composite FKs below can prove the dispatched line belongs to
    // THIS receipt's consignment, not to any consignment in the database. `shipment_id` is
    // redundant with the header's copy and exists only to close that chain.
    shipmentId: uuid('shipment_id'),
    shipmentItemId: uuid('shipment_item_id'),
    // The same pair one level up, for a receipt taken against a PO with no dispatch record. This
    // is what makes "ordered 5,000, received 4,800 across two deliveries" answerable for an
    // offline supplier, which is the only reason a manual receipt bothers naming an order.
    orderId: uuid('order_id'),
    orderItemId: uuid('order_item_id'),

    /**
     * WHAT it is, in registers of decreasing precision, at least one of which is required (see
     * `inward_lines_has_identity`).
     *
     *   - `component_id` — the global catalog row. The best answer, and the one that makes two
     *     orgs' receipts of the same part comparable. NOT a general-purpose identity column: it
     *     is a shortcut for the one material kind that has a global catalog receiving itself
     *     queries (supplier quality, price history). A new material kind does NOT get a column
     *     here by symmetry — it identifies itself through `order_item_id` below.
     *   - `order_item_id` (above) — whatever was ordered, whatever its kind, reached through
     *     `order_items.line_type`/`ref_id`/`name`. This is how a bare PCB says what it is, since
     *     a board has no MPN: it is the org's own part number at a gerber revision, which lives
     *     on the order line. Reusing that pointer is deliberate — the alternative is a nullable
     *     FK per kind on this table, and a fifth kind would make that unmanageable.
     *   - `mpn` / `manufacturer` — as printed on the label, for the part no catalog has yet. The
     *     same fallback-not-alternative arrangement as `inwards.vendor_name`: receiving must never
     *     be blocked on somebody else's data entry.
     *   - `description` — free text, the last resort. An unplanned board or an unlabelled bag.
     *
     * There is deliberately NO `inventory_item_id`. Resolving an arriving reel to one of the org's
     * own shelf records is a POSTING decision — it is a judgement about ownership and destination,
     * it does not apply at all to free issue, and it cannot be made before IQC has said what may
     * be posted. It belongs on the GRN line, and keeping it out of here is what stops two tables
     * holding the same resolution with no answer to which one is right.
     */
    componentId: uuid('component_id').references(() => components.id, {
      onDelete: 'restrict',
    }),
    mpn: text('mpn'),
    manufacturer: text('manufacturer'),
    // The org's own words about THIS line — "loose parts, no reel label". Not the catalog's
    // description, for the same reason `inventory_items.description` is not.
    description: text('description'),
    // Customer Part Number (customer drawing or proprietary BOM number)
    cpn: text('cpn'),
    /**
     * The label the consignment arrived under, stamped from the shipment line at receipt.
     *
     * A COPY, like `mpn`, `manufacturer`, `cpn`, `msl` and `rohs_status` above it — this table
     * has always snapshotted part identity off the shipment rather than joining for it, and lot
     * is the same kind of value. Leaving these three to be fetched through `shipment_item_id`
     * would have made them the only part identity on the receipt that is not on the receipt.
     *
     * Written from the shipment line, NOT typed at the gate. What the gate reads off the label
     * itself belongs to the GRN (`grn_lines` has its own lot columns), and keeping the two apart
     * is what lets a mismatch between what the vendor declared and what actually arrived be seen
     * rather than silently overwritten.
     *
     * Null on a receipt raised by hand rather than from a dispatch, and on anything that has no
     * lot — a board, a built product, a service line.
     */
    lotNumber: text('lot_number'),
    manufacturerLotCode: text('manufacturer_lot_number'),
    // Travels with the lot because it is the same label. See `shipment_items.date_code` for why
    // it is unconstrained text.
    dateCode: text('date_code'),

    // Moisture Sensitivity Level (e.g. 'MSL 1', 'MSL 3')
    msl: text('msl'),
    // RoHS compliance classification (e.g. 'Compliant', 'Non-Compliant', 'Exempt')
    rohsStatus: text('rohs_status'),

    /**
     * What kind of material this is. NULLABLE for two reasons, and the second is the one that
     * bites: on the dispatch path nothing upstream knows it (`shipment_items` does not classify,
     * so it is derived from the order line's type where possible and otherwise left for the
     * store), AND the enum covers only `component` and `pcb` today — an enclosure or a bag of
     * screws has no value to sit under and must arrive as NULL rather than be mislabelled.
     *
     * So NULL means "unclassified", never "component by default", and the post-to-stock step has
     * to handle it explicitly instead of assuming every line is classified. Not enforced by a
     * CHECK: forcing classification at the door would block receiving over a taxonomy.
     */
    materialKind: materialKind('material_kind'),

    /**
     * WHAT the quantities below count. Nullable with NO default: `pcs` would be right almost
     * always, which is exactly what makes it dangerous as a default — a panel line that nobody
     * filled in would silently claim to be pieces, and a board count read as a piece count is a
     * shortage discovered on the line. NULL says "nobody stated it", which is a question the
     * store can answer; `pcs` says something false with total confidence.
     *
     * On the dispatch path this is NOT copied from `order_items.unit`: that is loose text which
     * checkout always fills with `'NoS'`, outside this enum, so `createDispatchReceipt` writes
     * `pcs` explicitly and says why. Replacing it with the order line's real unit is UoM step 5.
     */
    unit: unitOfMeasure('unit'),

    /**
     * Expected vs actually counted, in `unit` above. Both nullable, and the pair is the whole
     * point: a line with only an expectation is a promise nobody has checked, a line with only a
     * count is material nobody promised, and both are real. The CHECK refuses only the row that
     * has neither.
     *
     * `integer`, not `numeric`, even with a unit column present — every unit the enum offers is
     * countable, and UNITS_OF_MEASURE is committed to base units if weight or volume is ever added,
     * so a whole number is always enough to say what arrived. It also keeps the reconciliation
     * joins comparing like with like against `shipment_items.quantity` and
     * `inventory_item_packagings.stock`, both integer.
     *
     * If fractional receipts ever become real, integer → `numeric` is a widening ALTER that loses
     * nothing, whereas guessing `numeric` now and reversing it would not be. Integer is the
     * reversible choice.
     */
    expectedQty: integer('expected_qty'),
    receivedQty: integer('received_qty'),

    // What the person at the gate saw — a crushed carton, a missing reel label, tape resealed.
    // Free text: it is evidence for whoever inspects next, not a value anything branches on.
    remarks: text('remarks'),

    // NULL means the dispatch trigger wrote this line; a membership means somebody added or
    // counted it at the gate. Same convention as the header.
    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // The line's org must be the receipt's org. Without this the copy is only an assertion, and
    // every `(id, org_id)` pair a GRN or IQC row later points at inherits that weakness.
    foreignKey({
      columns: [t.inwardId, t.orgId],
      foreignColumns: [inwards.id, inwards.orgId],
      name: 'inward_lines_inward_org_fk',
    }).onDelete('cascade'),
    // ...and the line's consignment must be the receipt's consignment.
    foreignKey({
      columns: [t.inwardId, t.shipmentId],
      foreignColumns: [inwards.id, inwards.shipmentId],
      name: 'inward_lines_inward_shipment_fk',
    }).onDelete('cascade'),
    // ...which is what makes this one mean something: the dispatched line belongs to that same
    // consignment. Without the pair above, this would only prove it belongs to SOME shipment.
    foreignKey({
      columns: [t.shipmentItemId, t.shipmentId],
      foreignColumns: [shipmentItems.id, shipmentItems.shipmentId],
      name: 'inward_lines_shipment_item_fk',
    }).onDelete('restrict'),
    // The same two-step for the order, for a receipt taken with no dispatch record behind it.
    foreignKey({
      columns: [t.inwardId, t.orderId],
      foreignColumns: [inwards.id, inwards.orderId],
      name: 'inward_lines_inward_order_fk',
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.orderItemId, t.orderId],
      foreignColumns: [orderItems.id, orderItems.orderId],
      name: 'inward_lines_order_item_fk',
    }).onDelete('restrict'),
    // Line numbers are unique within a receipt and that is the ONLY uniqueness here — see the
    // header comment: the same part can legitimately appear on two lines of one receipt.
    unique('uq_inward_lines_inward_line_no').on(t.inwardId, t.lineNo),
    // The target for the GRN and IQC rows that will point back at a line, so their own `org_id`
    // copies stay unfalsifiable. Same trick as `uq_inwards_id_org`.
    unique('uq_inward_lines_id_org').on(t.id, t.orgId),
    // And the target for a GRN line proving it belongs to the receipt it was cut from.
    unique('uq_inward_lines_id_inward').on(t.id, t.inwardId),

    // "How much of this dispatched line actually landed" — the reconciliation join, and what
    // writes the projection back onto `shipment_items`.
    index('idx_inward_lines_shipment_item').on(t.shipmentItemId),
    // "Ordered 5,000, received how many" — summed across every receipt against the PO line.
    index('idx_inward_lines_order_item').on(t.orderItemId),
    // "Have we ever received this part, and at what quality" — the supplier-quality and
    // price-history joins, per tenant.
    index('idx_inward_lines_org_component').on(t.orgId, t.componentId),

    check('inward_lines_line_no_positive', sql`${t.lineNo} > 0`),
    // An expectation of zero is not an expectation; a COUNT of zero is a short delivery and has
    // to be recordable. The asymmetry is deliberate.
    check(
      'inward_lines_expected_qty_positive',
      sql`${t.expectedQty} IS NULL OR ${t.expectedQty} > 0`,
    ),
    check(
      'inward_lines_received_qty_non_negative',
      sql`${t.receivedQty} IS NULL OR ${t.receivedQty} >= 0`,
    ),
    // A line with neither number is noise — it records that nothing was promised and nothing
    // counted.
    check(
      'inward_lines_has_a_quantity',
      sql`${t.expectedQty} IS NOT NULL OR ${t.receivedQty} IS NOT NULL`,
    ),
    /**
     * A line must say what it is in at least one of the four registers. All four, and not just
     * the first two, because the earlier `component_id OR mpn` version silently made this table
     * component-only: a bare PCB has no catalog row and no MPN — it is identified by the org's own
     * part number and gerber revision — so a dispatched board line satisfied neither branch and
     * was rejected outright. Widening it is what lets the table hold the second value of the
     * `material_kind` enum it already declares.
     *
     * The order matters as a statement of preference, not to the DB: the catalog row is the best
     * answer, `order_item_id` reaches whatever was ordered through `order_items.name`/`ref_id`
     * whatever its kind, the printed MPN covers a part no catalog has, and free text is the last
     * resort for an unplanned board or an unlabelled bag. Deliberately weak — a receipt must never
     * be blocked because the thing on the dock does not fit a taxonomy.
     */
    check(
      'inward_lines_has_identity',
      sql`${t.componentId} IS NOT NULL OR ${t.orderItemId} IS NOT NULL OR ${t.mpn} IS NOT NULL OR ${t.description} IS NOT NULL`,
    ),
    // MATCH SIMPLE defence, twice over: a composite FK stops being checked the moment any of its
    // columns is null, so a line naming a shipment item with no shipment — or an order item with
    // no order — would escape the guards above entirely and could point anywhere.
    check(
      'inward_lines_shipment_item_requires_shipment',
      sql`${t.shipmentItemId} IS NULL OR ${t.shipmentId} IS NOT NULL`,
    ),
    check(
      'inward_lines_order_item_requires_order',
      sql`${t.orderItemId} IS NULL OR ${t.orderId} IS NOT NULL`,
    ),
  ],
);

export type InwardLineRow = typeof inwardLines.$inferSelect;

/**
 * inward_discrepancy_number_sequences — atomic, gap-free counters for discrepancy notes.
 *
 * Scoped per org and per calendar year (DISC-YYYY-00001). One row per (org_id, year).
 * Allocation bumps `next_value` under row lock in the transaction that writes the discrepancy.
 */
export const inwardDiscrepancyNumberSequences = pgTable(
  'inward_discrepancy_number_sequences',
  {
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    year: integer('year').notNull(),
    nextValue: bigint('next_value', { mode: 'number' }).notNull().default(0),
    prefix: text('prefix').notNull().default('DISC-'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('uq_inward_discrepancy_number_sequences').on(t.orgId, t.year)],
);

export type InwardDiscrepancyNumberSequenceRow =
  typeof inwardDiscrepancyNumberSequences.$inferSelect;

/**
 * inward_discrepancies — records receipt-stage mismatches (shortage, excess, damage,
 * mpn_mismatch, mislabeled, doc_mismatch).
 *
 * Raised during unloading (Gate) or unpacking & verification (Store).
 *
 * While any discrepancy on an inward is in 'open' status, GRN issue (posting to inventory stock)
 * is blocked to prevent discrepant goods from entering usable production inventory.
 */
export const inwardDiscrepancies = pgTable(
  'inward_discrepancies',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    inwardId: uuid('inward_id')
      .notNull()
      .references(() => inwards.id, { onDelete: 'cascade' }),
    inwardLineId: uuid('inward_line_id').references(() => inwardLines.id, {
      onDelete: 'set null',
    }),
    discrepancyNumber: text('discrepancy_number').notNull(),
    category: inwardDiscrepancyCategory('category').notNull(),
    status: inwardDiscrepancyStatus('status')
      .notNull()
      .default(DEFAULT_INWARD_DISCREPANCY_STATUS),
    affectedQty: integer('affected_qty'),
    remarks: text('remarks'),
    immediateActionTaken: text('immediate_action_taken'),
    disposition: text('disposition'),
    resolutionRemarks: text('resolution_remarks'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolvedByMembershipId: uuid('resolved_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_inward_discrepancy_number').on(t.orgId, t.discrepancyNumber),
    index('idx_inward_discrepancies_inward').on(t.inwardId),
    index('idx_inward_discrepancies_line').on(t.inwardLineId),
    index('idx_inward_discrepancies_org_status').on(t.orgId, t.status),
  ],
);

export type InwardDiscrepancyRow = typeof inwardDiscrepancies.$inferSelect;

/**
 * inward_documents — the paperwork a delivery is checked against at the gate, one row per
 * (receipt, kind).
 *
 * THREE kinds and no more (see INWARD_DOCUMENT_KINDS), which is why this is an enum column and
 * not the free-text `documents.kind` beside it: the set is not being discovered, it is the
 * checklist the gate works through, and the code branches on every member. The invoice may not
 * be skipped — `gateEntrySchema` requires it before an arrival can be recorded at all — because
 * an invoice chased after the truck has left is the failure this exists to prevent.
 *
 * `document_id` is NULLABLE and the CHECK below pins that null to `purchase_order` alone. Our PO
 * is already on the platform, so there is no file to attach; what a gate person records against
 * it is only the assertion that what arrived matches what we ordered. Filing a copy of our own
 * PO as an upload would create a second, divergent authority for the same document.
 *
 * Its own table rather than columns on `inwards` because each row carries an ACTOR: who checked
 * this paper and when. Three slots would have been three columns, but "verified by whom" is
 * what makes the row evidence rather than a checkbox, and that is per-document — the person who
 * takes the challan at the gate is routinely not the one who matches the invoice afterwards.
 *
 * Verification is deliberately not required to save: attaching the file and asserting it is
 * correct are separate acts, and forcing them together would only teach the gate to tick both.
 */
export const inwardDocuments = pgTable(
  'inward_documents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // The receiving org, copied down and made unfalsifiable by the composite FK below.
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    inwardId: uuid('inward_id')
      .notNull()
      .references(() => inwards.id, { onDelete: 'cascade' }),
    kind: inwardDocumentKind('kind').notNull(),
    /**
     * The uploaded file, for the two kinds that have one. RESTRICT rather than cascade: this row
     * is the evidence that a delivery was checked against a particular piece of paper, so
     * deleting the file out from under it would leave an assertion pointing at nothing.
     */
    documentId: uuid('document_id').references(() => documents.id, {
      onDelete: 'restrict',
    }),
    // Null until somebody asserts the paper is right. The pair is the whole point of the table:
    // `verified_at` alone would say a check happened with nobody's name on it.
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    verifiedByMembershipId: uuid('verified_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    // Who attached the row. Null where a backfill or an import did it, matching the header.
    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // The row's org must be the receipt's org, for the same reason `inward_lines` carries one:
    // without it the copy is an assertion rather than a fact the database holds.
    foreignKey({
      columns: [t.inwardId, t.orgId],
      foreignColumns: [inwards.id, inwards.orgId],
      name: 'inward_documents_inward_org_fk',
    }).onDelete('cascade'),
    // ...and the file must belong to that same org. This is the tenant guard on the attach path:
    // without it a caller could quote any document id they had ever seen and hang another
    // company's invoice on their own receipt.
    foreignKey({
      columns: [t.documentId, t.orgId],
      foreignColumns: [documents.id, documents.orgId],
      name: 'inward_documents_document_org_fk',
    }).onDelete('restrict'),

    // One row per paper. Replacing a challan is an update of the row, not a second one — two
    // challans on a receipt would leave nobody able to say which was checked.
    unique('uq_inward_documents_inward_kind').on(t.inwardId, t.kind),
    // The gate screen's read: every paper on this receipt, in one query.
    index('idx_inward_documents_inward').on(t.inwardId),

    /*
     * What a null `document_id` is allowed to mean, per kind.
     *
     * `purchase_order` must have none — ours is already on the platform, and filing a copy would
     * create a second authority for the same document. `invoice` must have one, which is the
     * backstop behind the required `invoiceDocumentId`: no second writer can file an invoice with
     * nothing behind it.
     *
     * `delivery_challan` may go either way, and that asymmetry is the point. The gate is routinely
     * handed a challan, checks it against the cartons and hands it back with the driver — the
     * check happened, there is simply no scan. Refusing that row forced the gate to either lie
     * with an upload or leave a real verification unrecorded.
     */
    check(
      'inward_documents_file_matches_kind',
      sql`(${t.kind} = 'purchase_order' AND ${t.documentId} IS NULL)
          OR (${t.kind} = 'invoice' AND ${t.documentId} IS NOT NULL)
          OR ${t.kind} = 'delivery_challan'`,
    ),
    // A verification has a time and a person or it has neither. Half a stamp is not evidence.
    check(
      'inward_documents_verified_pair',
      sql`(${t.verifiedAt} IS NULL) = (${t.verifiedByMembershipId} IS NULL)`,
    ),
  ],
);

export type InwardDocumentRow = typeof inwardDocuments.$inferSelect;

/**
 * inward_photos — what the gate photographed: the driver, the vehicle, the packages.
 *
 * Its own table rather than more `inward_documents` kinds: that list is deliberately the three
 * papers a delivery is CHECKED against, each verified once, and a photo is evidence of a
 * different kind — there can be several, and none is "verified". Optional throughout; a photo
 * is attached because something is worth showing, never to clear a required field.
 */
export const inwardPhotos = pgTable(
  'inward_photos',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    inwardId: uuid('inward_id')
      .notNull()
      .references(() => inwards.id, { onDelete: 'cascade' }),
    kind: inwardPhotoKind('kind').notNull(),
    // RESTRICT for the reason `inward_documents` gives: this row is evidence of how the delivery
    // arrived, and deleting the file would leave the claim pointing at nothing.
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'restrict' }),
    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Same two tenant guards as `inward_documents`: the row's org is the receipt's, and the file
    // belongs to that org, so nobody can hang another company's photo on their receipt.
    foreignKey({
      columns: [t.inwardId, t.orgId],
      foreignColumns: [inwards.id, inwards.orgId],
      name: 'inward_photos_inward_org_fk',
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.documentId, t.orgId],
      foreignColumns: [documents.id, documents.orgId],
      name: 'inward_photos_document_org_fk',
    }).onDelete('restrict'),
    // A file is one photo of a receipt, not two.
    unique('uq_inward_photos_inward_document').on(t.inwardId, t.documentId),
    index('idx_inward_photos_inward').on(t.inwardId),
  ],
);

export type InwardPhotoRow = typeof inwardPhotos.$inferSelect;
