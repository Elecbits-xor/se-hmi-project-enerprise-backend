import { and, asc, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbClient } from '../../db/client.js';
import {
  addresses,
  assemblyProjects,
  boxbuildProjects,
  sourcingProjects,
  fabProjects,
  memberships,
  orderInstallments,
  orderItems,
  orders,
  organizations,
  projects,
  shipmentEvents,
  shipmentItems,
  shipments,
  users,
  type AddressRow,
  type OrderInstallmentRow,
  type ShipmentRow,
} from '../../db/schema/index.js';
import type { QuotePackagingSnapshot, QuoteUomSnapshot } from '../../db/schema/index.js';
import type {
  OrderFulfilmentStatus,
  OrderPaymentStatus,
  OrderReleaseRule,
  BomType,
  OrderStatus,
  ProjectType,
  ShipmentTransportMode,
  ShipmentType,
} from '../../shared/constants/constants.js';

/**
 * Data access for the ORDER READS of the dispatch plane (docs/29 C1, and V1 when the vendor
 * side lands). Separate from `payments/payment.order.repository.ts` on purpose: that one owns
 * the checkout WRITE — it is the only place orders are created — while this one answers
 * "where do my orders stand", which needs joins and derived counts checkout has no use for.
 *
 * Every read here is bounded by the BUYER's org. The vendor's equivalent will bound by
 * `seller_org_id` instead; that is the only difference between the two sides, which is why the
 * row shape and the DTO are shared.
 */

// Two joins onto the same table need aliases — the buyer and the seller are both organizations.
const buyerOrg = alias(organizations, 'orders_buyer_org');
const sellerOrg = alias(organizations, 'orders_seller_org');

/**
 * Which side of the order the caller is on. An order has exactly two parties, and every read here
 * is bounded by one of them: the customer tree scopes on `org_id` (the buyer), the vendor tree on
 * `seller_org_id`.
 *
 * Stated as a parameter rather than two near-identical repositories because the joins, the derived
 * counts and the ordering are the same question asked from opposite ends — duplicating them is how
 * the two sides end up disagreeing about what an order looks like.
 *
 * It is also what keeps the vendor mount safe without a `portal_type` column. `orders` has none,
 * unlike `documents`: a two-faced org does not need one here, because its purchases match on
 * `org_id` and its sales on `seller_org_id`, so the same row can never appear on both trees.
 *
 */
export type OrderScope = { side: 'buyer' | 'seller'; orgId: string };

// The caller's side, as a WHERE predicate: its purchases match on `org_id`, its sales on
// `seller_org_id`.
const scopePredicate = (scope: OrderScope) =>
  scope.side === 'buyer'
    ? eq(orders.orgId, scope.orgId)
    : eq(orders.sellerOrgId, scope.orgId);

// Which end of the order the reading org is on — the side that was asked for, selected as a column
// so every row carries it.
const sideColumn = (scope: OrderScope) => sql<'buyer' | 'seller'>`${scope.side}::text`;

/**
 * How many timeline rows a shipment document carries. A ceiling rather than a page size: fifty is
 * far above what hand-entered tracking produces (three to five lifecycle events, a handful of
 * milestones), so it bounds the read without truncating anything real.
 */
export const SHIPMENT_TIMELINE_LIMIT = 50;

/**
 * What counts as a LIVE allocation against an order line (docs/28 §5.7).
 *
 * Exported and reused verbatim by the WRITE that enforces the ceiling (`orders.shipment.
 * repository.ts`), rather than restated there. The read below turns this into the `remainingQty`
 * a vendor plans against; the write refuses anything beyond it. Two copies of this predicate is
 * precisely how a screen ends up offering units the write path rejects — the disagreement §5.7
 * exists to prevent — so it is one SQL fragment with one definition.
 *
 * Both clauses matter: a `cancelled` or `returned` consignment released its quantity, and a
 * replacement row re-ships quantity the rejected consignment already allocated (D9).
 */
export const LIVE_ALLOCATION_FILTER = sql`${shipments.status} not in ('cancelled', 'returned')
  and ${shipmentItems.replacementOfShipmentItemId} is null`;

/** Escape LIKE/ILIKE metacharacters so a user's `%`/`_` match literally, not as wildcards
 *  (`\` is Postgres's default ILIKE escape char). Same helper the document/org lists use. */
const likePattern = (term: string): string =>
  `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

/**
 * One order enriched for a list row: both parties' names, the project's name, and the counts a
 * list has to render. Flat rather than nested because that is what a single SELECT returns; the
 * DTO does the nesting.
 */
export type OrderSummaryRow = {
  id: string;
  orderNumber: string;
  /*
   * Which end of this order the READING org is on: `buyer` on something it bought, `seller` on
   * something it sold. Constant for a read, because the face already decides it.
   */
  side: 'buyer' | 'seller';
  /** The buyer's PO for this order, frozen at checkout from the agreement. */
  poNumber: string | null;
  projectId: string;
  projectName: string | null;
  /** From the `projects` supertype, which is the only place the kind lives. */
  projectType: ProjectType;
  /** Sourcing only — null for the other three, which have no BOM. */
  projectBomType: BomType | null;
  buyerOrgId: string;
  buyerOrgName: string;
  sellerOrgId: string;
  sellerOrgName: string;
  status: OrderStatus;
  paymentStatus: OrderPaymentStatus;
  fulfilmentStatus: OrderFulfilmentStatus;
  currency: string;
  totalAmount: number;
  amountPaid: number;
  lineCount: number;
  shipmentsTotal: number;
  shipmentsInTransit: number;
  shipmentsDelivered: number;
  shipmentsReceived: number;
  createdAt: Date;
};

/**
 * A list row: the summary plus the hold marker. Kept off `OrderSummaryRow` because the detail
 * builds its summary from a header that does not select it, and nothing in the summary DTO shows it.
 */
export type OrderListRow = OrderSummaryRow & {
  // Set while the order refuses new dispatches; the order itself stays `open`.
  heldAt: Date | null;
  /*
   * When the row last moved. The public order DTO leaves this off — the list the portals
   * render is ordered by it only when asked, and shows `createdAt`. The vendor overview's
   * recent-activity list is ordered by it, and reads it back off the row.
   */
  updatedAt: Date;
};

/**
 * The order header for the detail read: everything `OrderSummaryRow` carries EXCEPT the counts,
 * plus the two columns only the detail exposes.
 *
 * The counts are omitted on purpose. The detail already fetches the lines and the shipments, so it
 * can count them in memory — which is not merely cheaper but safer: a separate count query is a
 * second definition of "how many shipments does this order have", and the two would eventually
 * disagree with the list it is sitting next to.
 */
export type OrderDetailHeaderRow = Omit<
  OrderSummaryRow,
  | 'lineCount'
  | 'shipmentsTotal'
  | 'shipmentsInTransit'
  | 'shipmentsDelivered'
  | 'shipmentsReceived'
> & {
  releaseRule: OrderReleaseRule;
  // The frozen `addresses` row, as jsonb. Untyped here because nothing guarantees its shape — the
  // DTO parses it leniently.
  shippingSnapshot: unknown;
};

/** One order line with its derived quantities. `remainingQty` is arithmetic, so the DTO does it. */
export type OrderLineFulfilmentRow = {
  orderItemId: string;
  name: string;
  description: string | null;
  uom: QuoteUomSnapshot | null;
  packaging: QuotePackagingSnapshot | null;
  unitAmount: number;
  orderedQty: number;
  cancelledQty: number;
  allocatedQty: number;
  dispatchedQty: number;
  deliveredQty: number;
  acceptedQty: number;
  rejectedQty: number;
};

export type ShipmentLastEvent = {
  code: string;
  description: string;
  location: string | null;
  occurredAt: Date;
};

/**
 * One consignment in full, with the order-level facts the response needs beside it.
 *
 * The order is joined for four things a shipment cannot know alone: its number, the currency (a
 * consignment is priced by the lines it carries, so `shipments` has no currency column), and the
 * release rule + amount paid behind the `orderPayment` block.
 */
/** The issuer's registered identity as a challan prints it. Null where no profile is on file. */
export type SellerBilling = {
  legalName: string | null;
  tradeName: string | null;
  taxId: string | null;
  taxIdType: string | null;
  line1: string | null;
  line2: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  country: string | null;
};

export type ShipmentDetailRow = {
  // The seller's letterhead, read from its default billing profile, and where the supply is
  // taxed. Both for the delivery challan (docs/40).
  sellerBilling: SellerBilling | null;
  placeOfSupply: string | null;
  id: string;
  shipmentNumber: string;
  orderId: string;
  orderNumber: string;
  projectId: string;
  projectType: ProjectType;
  projectBomType: BomType | null;
  buyerOrgId: string;
  buyerOrgName: string;
  sellerOrgId: string;
  sellerOrgName: string;
  currency: string;
  releaseRule: OrderReleaseRule;
  amountPaid: number;
  status: ShipmentRow['status'];
  trackingStatus: ShipmentRow['trackingStatus'];
  carrier: string | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  shipFromSnapshot: unknown;
  shipToSnapshot: unknown;
  eWayBillNumber: string | null;
  eWayBillValidUntil: Date | null;
  challanNumber: string | null;
  vehicleNumber: string | null;
  challanDate: Date | null;
  // `numeric` arrives as a string from the driver; the DTO parses it (docs/46 phase 0).
  boxCount: number;
  totalWeightKg: string | null;
  shipmentType: ShipmentType;
  transportMode: ShipmentTransportMode | null;
  readyAt: Date | null;
  expectedDeliveryAt: Date | null;
  dispatchedAt: Date | null;
  deliveredAt: Date | null;
  receivedAt: Date | null;
  lastTrackedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

/** One line of a consignment, with the name and frozen price from the order line it draws down. */
export type ShipmentItemDetailRow = {
  id: string;
  orderItemId: string;
  name: string;
  /** From the ORDER line, not the consignment: what shipped is counted in what was ordered. */
  uom: QuoteUomSnapshot | null;
  quantity: number;
  unitAmount: number;
  shippedMpnOrName: string | null;
  manufacturer: string | null;
  dateCode: string | null;
  supplierPartNumber: string | null;
  lotNumber: string | null;
  manufacturerLotCode: string | null;
  countryOfOrigin: string | null;
  packaging: QuotePackagingSnapshot | null;
  receivedQty: number | null;
  acceptedQty: number | null;
  rejectedQty: number | null;
  rejectionReason: string | null;
};

/** One timeline entry. `actorName` is null for carrier and system events — nobody clicked. */
export type ShipmentEventDetailRow = {
  id: string;
  code: string;
  source: 'vendor' | 'carrier' | 'customer' | 'platform';
  description: string;
  location: string | null;
  occurredAt: Date;
  createdAt: Date;
  actorMembershipId: string | null;
  actorName: string | null;
};

/**
 * One consignment for the order's shipment list — WITHOUT the fields that are identical for every
 * shipment on the order (order number, both orgs, currency). Those are constant because
 * `shipments_order_fk` binds each shipment to one order's buyer and seller, so re-joining `orders`
 * and two `organizations` aliases per row would be three joins to re-derive what the header holds.
 * The DTO stamps them on instead.
 */
export type OrderShipmentRow = {
  id: string;
  shipmentNumber: string;
  projectId: string;
  status: ShipmentRow['status'];
  trackingStatus: ShipmentRow['trackingStatus'];
  carrier: string | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  itemCount: number;
  totalQty: number;
  value: number;
  expectedDeliveryAt: Date | null;
  dispatchedAt: Date | null;
  deliveredAt: Date | null;
  receivedAt: Date | null;
  lastEvent: ShipmentLastEvent | null;
  createdAt: Date;
  updatedAt: Date;
};

/**
 * The newest event per shipment, in ONE query, as a Map — the same idiom `chat.repository.ts` uses
 * for unread counts, and for the same reason: the alternative is a query per shipment, or dragging
 * back every scan of every consignment to keep one row of each.
 *
 * Ordered by `occurred_at`, the carrier's own clock, NOT `created_at`: scans arrive late and out
 * of order, and the newest thing that HAPPENED is what a timeline shows. `created_at` and `id`
 * break ties so the result is deterministic.
 */
const lastEventsFor = async (
  db: DbClient,
  shipmentIds: string[],
): Promise<Map<string, ShipmentLastEvent>> => {
  // An `IN ()` is invalid SQL, and an order with no shipments should cost no query at all.
  if (shipmentIds.length === 0) return new Map();

  const rows = await db.orm
    .selectDistinctOn([shipmentEvents.shipmentId], {
      shipmentId: shipmentEvents.shipmentId,
      code: shipmentEvents.code,
      description: shipmentEvents.description,
      location: shipmentEvents.location,
      occurredAt: shipmentEvents.occurredAt,
    })
    .from(shipmentEvents)
    .where(inArray(shipmentEvents.shipmentId, shipmentIds))
    // DISTINCT ON requires its expression to lead the ORDER BY; the rest picks the winner.
    .orderBy(
      shipmentEvents.shipmentId,
      desc(shipmentEvents.occurredAt),
      desc(shipmentEvents.createdAt),
      desc(shipmentEvents.id),
    );

  return new Map(rows.map((row) => [row.shipmentId, row]));
};

export const createOrdersRepository = (db: DbClient) => ({
  /**
   * A page of the buyer's orders plus the total matching the filter, so the caller can build
   * the page envelope without a second round of its own.
   *
   * Newest first, with `id` as the tiebreaker: offset paging can otherwise skip or duplicate a
   * row when two orders share a `created_at`, which they do whenever a customer checks out with
   * several vendors in one sitting.
   *
   * The counts come from two GROUPED subqueries joined once, not from correlated subqueries per
   * row: an order with no shipments must still appear (LEFT JOIN + coalesce), and a page of 100
   * orders should not become 500 round trips inside Postgres.
   */
  list: async (opts: {
    scope: OrderScope;
    status?: OrderStatus;
    paymentStatus?: OrderPaymentStatus;
    fulfilmentStatus?: OrderFulfilmentStatus;
    projectId?: string;
    sellerOrgId?: string;
    buyerOrgId?: string;
    search?: string;
    // `createdAt` for the order list; `updatedAt` for a "recent activity" view, where an order
    // that just moved should surface above one that was merely placed recently.
    orderBy?: 'createdAt' | 'updatedAt';
    limit: number;
    offset: number;
  }): Promise<{ rows: OrderListRow[]; total: number }> => {
    const orderColumn =
      opts.orderBy === 'updatedAt' ? orders.updatedAt : orders.createdAt;
    const scope = and(
      // The caller's own side, first and non-negotiable. `scopeColumn` is what makes the two
      // portals one query: the customer is the buyer, the vendor the seller, and the filters
      // below are the OTHER party — so a `buyerOrgId` filter arriving on the vendor tree narrows
      // within that vendor's own sales and can never reach another seller's orders.
      scopePredicate(opts.scope),
      opts.status ? eq(orders.status, opts.status) : undefined,
      opts.paymentStatus ? eq(orders.paymentStatus, opts.paymentStatus) : undefined,
      opts.fulfilmentStatus
        ? eq(orders.fulfilmentStatus, opts.fulfilmentStatus)
        : undefined,
      opts.projectId ? eq(orders.projectId, opts.projectId) : undefined,
      opts.sellerOrgId ? eq(orders.sellerOrgId, opts.sellerOrgId) : undefined,
      opts.buyerOrgId ? eq(orders.orgId, opts.buyerOrgId) : undefined,
      opts.search ? ilike(orders.orderNumber, likePattern(opts.search)) : undefined,
    );

    const lineCounts = db.orm
      .select({
        orderId: orderItems.orderId,
        lineCount: sql<number>`count(*)::int`.as('line_count'),
      })
      .from(orderItems)
      .groupBy(orderItems.orderId)
      .as('line_counts');

    // One pass over shipments per order. `cancelled` is excluded from the total because a
    // cancelled consignment released its allocation and is not a thing in flight; it is still a
    // row, so counting it would make "3 shipments" mean something the customer cannot see.
    const shipmentCounts = db.orm
      .select({
        orderId: shipments.orderId,
        total:
          sql<number>`count(*) filter (where ${shipments.status} <> 'cancelled')::int`.as(
            'shipments_total',
          ),
        inTransit:
          sql<number>`count(*) filter (where ${shipments.status} = 'dispatched')::int`.as(
            'shipments_in_transit',
          ),
        delivered:
          sql<number>`count(*) filter (where ${shipments.status} = 'delivered')::int`.as(
            'shipments_delivered',
          ),
        received:
          sql<number>`count(*) filter (where ${shipments.status} = 'received')::int`.as(
            'shipments_received',
          ),
      })
      .from(shipments)
      .groupBy(shipments.orderId)
      .as('shipment_counts');

    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select({
          id: orders.id,
          orderNumber: orders.orderNumber,
          poNumber: orders.poNumber,
          projectId: orders.projectId,
          // The supertype has no name — it lives in whichever detail table matches the kind, and
          // box build calls the column `project_name` rather than `name`. Exactly one arm can be
          // non-null for a given id.
          projectName: sql<string | null>`coalesce(
            ${sourcingProjects.name},
            ${assemblyProjects.name},
            ${fabProjects.name},
            ${boxbuildProjects.projectName}
          )`,
          // The kind, from the supertype. Unlike the name it is stored there, so no coalesce.
          projectType: projects.type,
          // Sourcing only; the left join leaves it null for the other three.
          projectBomType: sourcingProjects.bomType,
          buyerOrgId: orders.orgId,
          buyerOrgName: buyerOrg.name,
          sellerOrgId: orders.sellerOrgId,
          sellerOrgName: sellerOrg.name,
          side: sideColumn(opts.scope),
          status: orders.status,
          paymentStatus: orders.paymentStatus,
          fulfilmentStatus: orders.fulfilmentStatus,
          currency: orders.currency,
          totalAmount: orders.totalAmount,
          amountPaid: orders.amountPaid,
          lineCount: sql<number>`coalesce(${lineCounts.lineCount}, 0)::int`,
          shipmentsTotal: sql<number>`coalesce(${shipmentCounts.total}, 0)::int`,
          shipmentsInTransit: sql<number>`coalesce(${shipmentCounts.inTransit}, 0)::int`,
          shipmentsDelivered: sql<number>`coalesce(${shipmentCounts.delivered}, 0)::int`,
          shipmentsReceived: sql<number>`coalesce(${shipmentCounts.received}, 0)::int`,
          heldAt: orders.heldAt,
          createdAt: orders.createdAt,
          updatedAt: orders.updatedAt,
        })
        .from(orders)
        .innerJoin(buyerOrg, eq(buyerOrg.id, orders.orgId))
        .innerJoin(sellerOrg, eq(sellerOrg.id, orders.sellerOrgId))
        // `orders.project_id` is NOT NULL with an FK, so this can never drop a row.
        .innerJoin(projects, eq(projects.id, orders.projectId))
        .leftJoin(sourcingProjects, eq(sourcingProjects.id, orders.projectId))
        .leftJoin(assemblyProjects, eq(assemblyProjects.id, orders.projectId))
        .leftJoin(fabProjects, eq(fabProjects.id, orders.projectId))
        .leftJoin(boxbuildProjects, eq(boxbuildProjects.id, orders.projectId))
        .leftJoin(lineCounts, eq(lineCounts.orderId, orders.id))
        .leftJoin(shipmentCounts, eq(shipmentCounts.orderId, orders.id))
        .where(scope)
        .orderBy(desc(orderColumn), desc(orders.id))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(orders)
        .where(scope),
    ]);

    return { rows, total };
  },

  /**
   * One order's header, scoped to the buyer. The ONLY org-scoped read of the detail — it is what
   * proves ownership, so the three child reads below may key on `order_id` alone.
   *
   * No count subqueries, unlike `list()`: the detail derives those from the rows it already has.
   */
  findDetail: async (
    scope: OrderScope,
    id: string,
  ): Promise<OrderDetailHeaderRow | undefined> => {
    const rows = await db.orm
      .select({
        id: orders.id,
        orderNumber: orders.orderNumber,
        poNumber: orders.poNumber,
        projectId: orders.projectId,
        // Same four-way coalesce as list(): the supertype has no name, and box build spells the
        // column `project_name`.
        projectName: sql<string | null>`coalesce(
          ${sourcingProjects.name},
          ${assemblyProjects.name},
          ${fabProjects.name},
          ${boxbuildProjects.projectName}
        )`,
        // The kind, from the supertype. Unlike the name it is stored there, so no coalesce.
        projectType: projects.type,
        // Sourcing only; the left join leaves it null for the other three.
        projectBomType: sourcingProjects.bomType,
        buyerOrgId: orders.orgId,
        buyerOrgName: buyerOrg.name,
        sellerOrgId: orders.sellerOrgId,
        sellerOrgName: sellerOrg.name,
        side: sideColumn(scope),
        status: orders.status,
        paymentStatus: orders.paymentStatus,
        fulfilmentStatus: orders.fulfilmentStatus,
        currency: orders.currency,
        totalAmount: orders.totalAmount,
        amountPaid: orders.amountPaid,
        createdAt: orders.createdAt,
        releaseRule: orders.releaseRule,
        shippingSnapshot: orders.shippingSnapshot,
      })
      .from(orders)
      .innerJoin(buyerOrg, eq(buyerOrg.id, orders.orgId))
      .innerJoin(sellerOrg, eq(sellerOrg.id, orders.sellerOrgId))
      // `orders.project_id` is NOT NULL with an FK, so this can never drop a row.
      .innerJoin(projects, eq(projects.id, orders.projectId))
      .leftJoin(sourcingProjects, eq(sourcingProjects.id, orders.projectId))
      .leftJoin(assemblyProjects, eq(assemblyProjects.id, orders.projectId))
      .leftJoin(fabProjects, eq(fabProjects.id, orders.projectId))
      .leftJoin(boxbuildProjects, eq(boxbuildProjects.id, orders.projectId))
      .where(and(eq(orders.id, id), scopePredicate(scope)))
      .limit(1);

    return rows[0];
  },

  /**
   * The address a vendor's consignments leave from by default — a PREFILL for V3's required
   * `shipFrom`, read live rather than frozen, since nothing is snapshotted until a consignment
   * exists.
   *
   * No address type means "dispatch origin", so this picks the closest thing an org has
   * recorded: its default `shipping` address — the warehouse, for a vendor — and failing that
   * its `registered` office. Null when it has neither.
   *
   * Deliberately NOT widened to the `facility` addresses a warehouse now carries: those are
   * where a building stands, and several of them are, so there is nothing there that says which
   * one a consignment leaves from. A real dispatch origin belongs on the warehouse a
   * consignment is picked from, not inferred from the address table.
   *
   * Keyed on the org alone. The caller passes the seller of an order the header read has already
   * proved the caller is a party to, so this only ever reaches that order's vendor's addresses.
   */
  findDefaultShipFrom: async (orgId: string): Promise<AddressRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(addresses)
      .where(
        and(
          eq(addresses.orgId, orgId),
          or(
            and(eq(addresses.type, 'shipping'), eq(addresses.isDefault, true)),
            eq(addresses.type, 'registered'),
          ),
        ),
      )
      // Shipping before registered; `desc` because true sorts after false.
      .orderBy(desc(sql`${addresses.type} = 'shipping'`))
      .limit(1);

    return rows[0];
  },

  /**
   * Every line of the order with what has actually happened to it — the first aggregation of
   * `shipment_items` in the codebase, and the definition V3's allocation gate must match.
   *
   * The predicates are the whole point, so each sits on the same line as the number it produces:
   *
   *   allocated  — live consignments only, and NEVER a replacement row. Drafts COUNT: the §5.7
   *                ceiling exists so two vendor members drafting at once cannot both be told the
   *                same units are free. Replacements are excluded because the rejected consignment
   *                they re-ship already allocated that quantity (D9) — counting both would make
   *                re-shipping impossible.
   *   dispatched — 'delivered' and 'received' were reached THROUGH dispatch (the lifecycle is
   *                forward-only), so they must count, or the figure would FALL when a box arrives.
   *                'returned' is excluded: its quantity is already back in remainingQty.
   *   delivered  — same argument one step later; receiving is inspection AFTER delivery.
   *   accepted / rejected — only after inspection, which is exactly `status = 'received'`.
   *
   * Replacements are excluded from `allocated` ONLY. On a re-ship the units really did leave, so
   * they are dispatched and (once inspected) accepted — which is what lets accepted reach ordered
   * and the order close at all. The consequence: **dispatchedQty can exceed ordered − cancelled**,
   * so the §7.1 `before_dispatch` coverage gate must compute its OWN replacement-excluding figure.
   * A replacement is not a second sale, and billing it would charge for one unit twice.
   */
  listLineFulfilment: async (orderId: string): Promise<OrderLineFulfilmentRow[]> => {
    // Scoped to this order INSIDE the subquery — list() groups globally because it serves a page
    // of orders; here that would scan every allocation in the system to answer for one.
    const allocations = db.orm
      .select({
        orderItemId: shipmentItems.orderItemId,
        allocatedQty: sql<number>`coalesce(sum(${shipmentItems.quantity}) filter (
            where ${LIVE_ALLOCATION_FILTER}), 0)::int`.as('allocated_qty'),
        dispatchedQty: sql<number>`coalesce(sum(${shipmentItems.quantity}) filter (
            where ${shipments.status} in ('dispatched', 'delivered', 'received')), 0)::int`.as(
          'dispatched_qty',
        ),
        deliveredQty: sql<number>`coalesce(sum(${shipmentItems.quantity}) filter (
            where ${shipments.status} in ('delivered', 'received')), 0)::int`.as(
          'delivered_qty',
        ),
        // The inner coalesce is for the inspection columns, which are null until C7 runs.
        acceptedQty:
          sql<number>`coalesce(sum(coalesce(${shipmentItems.acceptedQty}, 0)) filter (
            where ${shipments.status} = 'received'), 0)::int`.as('accepted_qty'),
        rejectedQty:
          sql<number>`coalesce(sum(coalesce(${shipmentItems.rejectedQty}, 0)) filter (
            where ${shipments.status} = 'received'), 0)::int`.as('rejected_qty'),
      })
      .from(shipmentItems)
      .innerJoin(shipments, eq(shipments.id, shipmentItems.shipmentId))
      .where(eq(shipmentItems.orderId, orderId))
      .groupBy(shipmentItems.orderItemId)
      .as('line_allocations');

    return db.orm
      .select({
        orderItemId: orderItems.id,
        name: orderItems.name,
        description: orderItems.description,
        uom: orderItems.uom,
        packaging: orderItems.packaging,
        unitAmount: orderItems.unitAmount,
        orderedQty: orderItems.quantity,
        cancelledQty: orderItems.cancelledQuantity,
        // The OUTER coalesce is a different case from the inner ones above: a line with no
        // allocation at all has no row in the subquery, so the LEFT JOIN yields null, and the
        // contract promises 0.
        allocatedQty: sql<number>`coalesce(${allocations.allocatedQty}, 0)::int`,
        dispatchedQty: sql<number>`coalesce(${allocations.dispatchedQty}, 0)::int`,
        deliveredQty: sql<number>`coalesce(${allocations.deliveredQty}, 0)::int`,
        acceptedQty: sql<number>`coalesce(${allocations.acceptedQty}, 0)::int`,
        rejectedQty: sql<number>`coalesce(${allocations.rejectedQty}, 0)::int`,
      })
      .from(orderItems)
      .leftJoin(allocations, eq(allocations.orderItemId, orderItems.id))
      .where(eq(orderItems.orderId, orderId))
      .orderBy(asc(orderItems.createdAt), asc(orderItems.id));
  },

  /** Every consignment on the order, oldest first — this is history, so cancelled and returned
   *  ones stay in it. (The summary's `shipments.total` excludes cancelled: that is what is in
   *  flight, which is a different question.) */
  listShipments: async (orderId: string): Promise<OrderShipmentRow[]> => {
    const totals = db.orm
      .select({
        shipmentId: shipmentItems.shipmentId,
        itemCount: sql<number>`count(*)::int`.as('item_count'),
        totalQty: sql<number>`sum(${shipmentItems.quantity})::int`.as('total_qty'),
        // bigint × int is numeric, which the pg driver hands back as a STRING. Typed honestly
        // here and converted once below — `sql<number>` would be a lie that survives typecheck
        // and then concatenates instead of adding.
        value:
          sql<string>`coalesce(sum(${shipmentItems.quantity} * ${orderItems.unitAmount}), 0)`.as(
            'value',
          ),
      })
      .from(shipmentItems)
      .innerJoin(orderItems, eq(orderItems.id, shipmentItems.orderItemId))
      .where(eq(shipmentItems.orderId, orderId))
      .groupBy(shipmentItems.shipmentId)
      .as('shipment_totals');

    const rows = await db.orm
      .select({
        id: shipments.id,
        shipmentNumber: shipments.shipmentNumber,
        projectId: shipments.projectId,
        status: shipments.status,
        trackingStatus: shipments.trackingStatus,
        carrier: shipments.carrier,
        trackingNumber: shipments.trackingNumber,
        trackingUrl: shipments.trackingUrl,
        itemCount: sql<number>`coalesce(${totals.itemCount}, 0)::int`,
        totalQty: sql<number>`coalesce(${totals.totalQty}, 0)::int`,
        value: sql<string>`coalesce(${totals.value}, 0)`,
        expectedDeliveryAt: shipments.expectedDeliveryAt,
        dispatchedAt: shipments.dispatchedAt,
        deliveredAt: shipments.deliveredAt,
        receivedAt: shipments.receivedAt,
        createdAt: shipments.createdAt,
        updatedAt: shipments.updatedAt,
      })
      .from(shipments)
      .leftJoin(totals, eq(totals.shipmentId, shipments.id))
      .where(eq(shipments.orderId, orderId))
      // Oldest first: an order detail reads "shipment 1, 2, 3…". The newest-first board is C4.
      .orderBy(asc(shipments.createdAt), asc(shipments.id));

    const lastEvents = await lastEventsFor(
      db,
      rows.map((row) => row.id),
    );

    return rows.map((row) => ({
      ...row,
      value: Number(row.value),
      lastEvent: lastEvents.get(row.id) ?? null,
    }));
  },

  /**
   * One consignment of one order, scoped to the buyer (docs/29 C5).
   *
   * Keyed on the ORDER as well as the shipment, because the route is nested: `orderId` is not
   * decoration, it bounds the lookup, so a shipment id from a different order reads as absent
   * rather than being served under the wrong parent.
   *
   * The only org-scoped read of the detail — it proves the caller may see this consignment, so the
   * two child reads below key on `shipment_id` alone.
   */
  findShipmentDetail: async (
    scope: OrderScope,
    orderId: string,
    shipmentId: string,
  ): Promise<ShipmentDetailRow | undefined> => {
    const rows = await db.orm
      .select({
        id: shipments.id,
        shipmentNumber: shipments.shipmentNumber,
        orderId: shipments.orderId,
        orderNumber: orders.orderNumber,
        poNumber: orders.poNumber,
        projectId: shipments.projectId,
        projectType: projects.type,
        // Only a sourcing project has a BOM, so this is null for the other three.
        projectBomType: sourcingProjects.bomType,
        buyerOrgId: shipments.orgId,
        buyerOrgName: buyerOrg.name,
        sellerOrgId: shipments.sellerOrgId,
        sellerOrgName: sellerOrg.name,
        /*
         * The SELLER's registered identity, for the delivery challan's letterhead (docs/40).
         *
         * ONE subquery returning one object, not a field each. Having no default profile is
         * legal, and separate scalar subqueries are planned independently — they could each
         * settle on a different row and print one entity's registered name above another's tax
         * number, on a tax document, silently. One row chosen once cannot disagree with itself.
         *
         * Generic `taxId` + `taxIdType`, never `gstin`: the same two fields serve a VAT number or
         * an EIN with no schema change. The address is here because `ship_from_snapshot` is
         * NULLABLE — a consignment created without one would otherwise print a letterhead with a
         * tax number and no address.
         */
        sellerBilling: sql<SellerBilling | null>`(
          SELECT jsonb_build_object(
                   'legalName', bp.legal_name,
                   'tradeName', bp.trade_name,
                   'taxId', bp.tax_id,
                   'taxIdType', bp.tax_id_type,
                   'line1', bp.line1,
                   'line2', bp.line2,
                   'city', bp.city,
                   'state', bp.state,
                   'postalCode', bp.postal_code,
                   'country', bp.country)
            FROM billing_profiles bp
           WHERE bp.org_id = ${shipments.sellerOrgId}
           ORDER BY bp.is_default DESC, bp.created_at ASC, bp.id ASC
           LIMIT 1)`,
        // Frozen on the order at checkout, and the state a challan prints as "Place Of Supply".
        placeOfSupply: orders.placeOfSupply,
        currency: orders.currency,
        releaseRule: orders.releaseRule,
        amountPaid: orders.amountPaid,
        status: shipments.status,
        trackingStatus: shipments.trackingStatus,
        carrier: shipments.carrier,
        trackingNumber: shipments.trackingNumber,
        trackingUrl: shipments.trackingUrl,
        shipFromSnapshot: shipments.shipFromSnapshot,
        shipToSnapshot: shipments.shipToSnapshot,
        eWayBillNumber: shipments.eWayBillNumber,
        eWayBillValidUntil: shipments.eWayBillValidUntil,
        challanNumber: shipments.challanNumber,
        vehicleNumber: shipments.vehicleNumber,
        challanDate: shipments.challanDate,
        boxCount: shipments.boxCount,
        totalWeightKg: shipments.totalWeightKg,
        shipmentType: shipments.shipmentType,
        transportMode: shipments.transportMode,
        readyAt: shipments.readyAt,
        expectedDeliveryAt: shipments.expectedDeliveryAt,
        dispatchedAt: shipments.dispatchedAt,
        deliveredAt: shipments.deliveredAt,
        receivedAt: shipments.receivedAt,
        lastTrackedAt: shipments.lastTrackedAt,
        createdAt: shipments.createdAt,
        updatedAt: shipments.updatedAt,
      })
      .from(shipments)
      .innerJoin(orders, eq(orders.id, shipments.orderId))
      // Every shipment has a project, so this is an inner join; the BOM type is a left one
      // because only component sourcing has a row to find.
      .innerJoin(projects, eq(projects.id, shipments.projectId))
      .leftJoin(sourcingProjects, eq(sourcingProjects.id, shipments.projectId))
      .innerJoin(buyerOrg, eq(buyerOrg.id, shipments.orgId))
      .innerJoin(sellerOrg, eq(sellerOrg.id, shipments.sellerOrgId))
      .where(
        and(
          eq(shipments.id, shipmentId),
          eq(shipments.orderId, orderId),
          // `shipments` denormalises both parties from the order, so the same side switch works
          // here without joining back — held honest by the composite FK `shipments_order_fk`.
          scope.side === 'buyer'
            ? eq(shipments.orgId, scope.orgId)
            : scope.side === 'seller'
              ? eq(shipments.sellerOrgId, scope.orgId)
              : or(
                  eq(shipments.orgId, scope.orgId),
                  eq(shipments.sellerOrgId, scope.orgId),
                ),
        ),
      )
      .limit(1);

    return rows[0];
  },

  /**
   * What is in the box, joined to `order_items` for the name and frozen unit price — a consignment
   * allocates against an order line, it does not restate it.
   *
   * No aggregate query for `itemCount` / `totalQty` / `value`: the caller holds these rows and
   * counts them itself. A second query would be a second definition of the same number.
   */
  listShipmentItems: async (shipmentId: string): Promise<ShipmentItemDetailRow[]> =>
    db.orm
      .select({
        id: shipmentItems.id,
        orderItemId: shipmentItems.orderItemId,
        name: orderItems.name,
        uom: orderItems.uom,
        quantity: shipmentItems.quantity,
        unitAmount: orderItems.unitAmount,
        shippedMpnOrName: shipmentItems.shippedMpnOrName,
        manufacturer: shipmentItems.manufacturer,
        dateCode: shipmentItems.dateCode,
        supplierPartNumber: shipmentItems.supplierPartNumber,
        lotNumber: shipmentItems.lotNumber,
        manufacturerLotCode: shipmentItems.manufacturerLotCode,
        countryOfOrigin: shipmentItems.countryOfOrigin,
        packaging: shipmentItems.packaging,
        receivedQty: shipmentItems.receivedQty,
        acceptedQty: shipmentItems.acceptedQty,
        rejectedQty: shipmentItems.rejectedQty,
        rejectionReason: shipmentItems.rejectionReason,
      })
      .from(shipmentItems)
      .innerJoin(orderItems, eq(orderItems.id, shipmentItems.orderItemId))
      .where(eq(shipmentItems.shipmentId, shipmentId))
      .orderBy(asc(orderItems.name), asc(shipmentItems.id)),

  /**
   * The whole timeline, newest first, with the actor's name resolved.
   *
   * Ordered by `occurred_at` — the carrier's clock — not `created_at`, because a timeline shows
   * when things HAPPENED and scans arrive late and out of order. The other two columns break ties.
   *
   * Capped at the newest `SHIPMENT_TIMELINE_LIMIT`, not paged: the timeline is part of the shipment
   * DOCUMENT, so paging it would split one read into two calls on both portals for a list that is
   * normally three to five rows. The cap is a ceiling on a read nothing else bounds — a vendor can
   * add milestones by hand without limit — and it keeps `events[0]` usable as `lastEvent`, since the
   * newest rows are the ones kept. A carrier feed is what would make this genuinely long; that is
   * when a paged `GET …/shipments/{id}/events` earns its keep.
   */
  listShipmentEvents: async (shipmentId: string): Promise<ShipmentEventDetailRow[]> =>
    db.orm
      .select({
        id: shipmentEvents.id,
        code: shipmentEvents.code,
        source: shipmentEvents.source,
        description: shipmentEvents.description,
        location: shipmentEvents.location,
        occurredAt: shipmentEvents.occurredAt,
        createdAt: shipmentEvents.createdAt,
        actorMembershipId: shipmentEvents.actorMembershipId,
        actorName: users.fullName,
      })
      .from(shipmentEvents)
      .leftJoin(memberships, eq(memberships.id, shipmentEvents.actorMembershipId))
      .leftJoin(users, eq(users.id, memberships.userId))
      .where(eq(shipmentEvents.shipmentId, shipmentId))
      .orderBy(
        desc(shipmentEvents.occurredAt),
        desc(shipmentEvents.createdAt),
        desc(shipmentEvents.id),
      )
      .limit(SHIPMENT_TIMELINE_LIMIT),

  /** The customer's payment schedule, in the order they agreed to pay it.
   *
   *  Deliberately duplicated from `payment.order.repository.listInstallments` rather than imported:
   *  that repository owns the checkout WRITE — the only place an order is created — and pulling it
   *  into the goods-plane read to save four lines would cross the boundary this file's header sets
   *  out. */
  listInstallments: async (orderId: string): Promise<OrderInstallmentRow[]> =>
    db.orm
      .select()
      .from(orderInstallments)
      .where(eq(orderInstallments.orderId, orderId))
      .orderBy(asc(orderInstallments.sequence)),
});

export type OrdersRepository = ReturnType<typeof createOrdersRepository>;
