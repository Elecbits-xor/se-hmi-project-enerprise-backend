import { sql } from 'drizzle-orm';
import {
  bigint,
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
import { inwardKind, inwardSource, inwardStatus } from './enums.js';
import { memberships, organizations } from './identity.js';
import { orders } from './orders.js';
import { projects } from './projects.js';
import { shipments } from './shipments.js';
import {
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
 * (IN-000001, IN-000002, …).
 *
 * Per-org, NOT a kind in `number_sequences`, and the reason is the same one that put
 * `inventory_part_number_sequences` outside it: that table is global because the platform is
 * the sole SELLER and issues all outbound documents (orders, receipts, shipments). A receipt
 * is the opposite — it is issued by whoever is RECEIVING, which is any org on the platform,
 * so every org numbers its own gate from 1 with no relationship to anyone else's. A global
 * series here would hand one tenant IN/0311 and the next IN/0312, and neither could answer an
 * auditor asking where 0300–0310 went.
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
  // Per-org so a plant with its own scheme ("GRN-", "ACME-IN-") can have one without a
  // migration. Set on first allocation and left alone afterwards — changing it would make two
  // receipts numbered under different prefixes look unrelated.
  prefix: text('prefix').notNull().default('IN-'),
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
     * Who it came from when that is not an org — the name as written on the carton.
     *
     * A fallback, not an alternative: exactly one of these two identifies the sender (see the
     * CHECK below), and a receipt against a name is a receipt whose rejections cannot roll up
     * into supplier quality rating. Reconciling it to a real `vendor_org_id` once the supplier
     * is onboarded is the intended follow-up, which is why it is not `notNull` once set.
     */
    vendorName: text('vendor_name'),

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
     * The human-readable receipt number the godown actually says out loud — IN-000042.
     *
     * GENERATED by the server, not supplied: allocated from the org's counter above in the
     * same transaction that inserts the row, exactly as `internal_part_number` is. That is what
     * lets the dispatch path create a receipt with no human involved, where a required
     * user-entered field would fail the trigger. No endpoint accepts or edits it, which is what
     * makes it trustworthy as the number written on the carton.
     *
     * Same raw/key split as inventory's part number: `inward_number_key` is
     * normalize(inwardNumber) (trim + lowercase) and carries the uniqueness, which is per-ORG
     * rather than global — two tenants both having an IN-000042 is correct here. The counter
     * only moves forward so nothing can collide today; the key is the backstop for a counter
     * rolled back by a restore, and the shape a prefix change would need.
     */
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

    // Set when documents, per-line identity and quantities are all done — the point a GRN may
    // be cut. Its own pair rather than reusing `created_by`, because verifying is a different
    // person and a different permission (`inward:verify`) from receiving at the gate.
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

    // The gate dashboard and the store worklist: this org's receipts in a given state.
    index('idx_inwards_org_status').on(t.orgId, t.status),
    // "What is due this week" — the arrivals board.
    index('idx_inwards_org_expected_delivery').on(t.orgId, t.expectedDeliveryAt),
    // "Everything we have ever received from this vendor" — the supplier history view, and
    // the join the rejection-rate report starts from.
    index('idx_inwards_vendor').on(t.vendorOrgId),
    index('idx_inwards_shipment').on(t.shipmentId),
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
