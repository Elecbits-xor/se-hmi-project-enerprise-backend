import { and, eq, inArray, isNotNull, min, ne, notInArray } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  assemblyQuoteOrgSelections,
  assemblyQuotes,
  bomQuoteLines,
  bomQuoteOrgSelections,
  fabQuoteOrgSelections,
  fabQuotes,
  grnLines,
  grns,
  inwards,
  iqcTasks,
  ncrs,
  orderInstallments,
  orders,
  organizations,
  payments,
  poPiAgreements,
  projects,
  rfqRecipients,
  shipmentEvents,
  shipments,
  stockTransactions,
} from '../../db/schema/index.js';
import type {
  InwardStatus,
  OrderFulfilmentStatus,
  OrderPaymentStatus,
  PoPiStatus,
  RfqRecipientStatus,
  TimelineProjectType,
} from '../../shared/constants/constants.js';

type Org = { id: string; name: string };

/**
 * Everything the timeline is derived from, read in one pass. Raw facts only — what counts as a
 * stage being reached is decided in `sourcing.timeline.ts`, and how each fact reads as an event in
 * `sourcing.journey.ts`, so the rules sit in pure files and this one stays a list of reads.
 */
export type SourcingTimelineFacts = {
  project: { createdAt: Date; sharedAt: Date | null };
  recipients: {
    vendorOrgId: string;
    vendorName: string;
    vendorSlug: string;
    status: RfqRecipientStatus;
    createdAt: Date;
    updatedAt: Date;
  }[];
  /**
   * Who has forwarded a live price onto the customer's lines, and when the first one landed.
   * This, not the recipient status, is "they quoted": a recipient is promoted to `submitted` only
   * once EVERY line has settled, while its prices reach the customer line by line before that.
   */
  forwards: { vendorOrgId: string; vendorSlug: string; firstForwardedAt: Date | null }[];
  /** Sellers with at least one line the customer accepted, and when the first was accepted. */
  accepted: { vendorOrg: Org; vendorSlug: string; firstAcceptedAt: Date | null }[];
  agreements: {
    vendorOrg: Org;
    vendorSlug: string;
    status: PoPiStatus;
    poNumber: string | null;
    piNumber: string | null;
    poIssuedAt: Date | null;
    poRespondedAt: Date | null;
    piIssuedAt: Date | null;
    piRespondedAt: Date | null;
  }[];
  orders: {
    id: string;
    sellerOrgId: string;
    orderNumber: string;
    /** Integer paise, like every amount on the money plane. */
    totalAmount: number;
    currency: string;
    /** Checkout writes the order already live, so its creation is the order being placed. */
    createdAt: Date;
    paymentStatus: OrderPaymentStatus;
    fulfilmentStatus: OrderFulfilmentStatus;
    lastCapturedAt: Date | null;
    firstReadyAt: Date | null;
    firstDispatchedAt: Date | null;
    lastDeliveredAt: Date | null;
  }[];
  /** How each order's bill is split. `dueDate` is a calendar date, so it stays a string. */
  installments: {
    id: string;
    orderId: string;
    sequence: number;
    label: string | null;
    amount: number;
    status: string;
    dueDate: string | null;
  }[];
  /** Captured payments only — a failed or abandoned attempt is not money received. */
  payments: {
    orderId: string;
    installmentId: string;
    amount: number;
    capturedAt: Date;
  }[];
  shipments: {
    id: string;
    orderId: string;
    shipmentNumber: string;
    carrier: string | null;
    trackingNumber: string | null;
    readyAt: Date | null;
    dispatchedAt: Date | null;
    expectedDeliveryAt: Date | null;
    deliveredAt: Date | null;
  }[];
  /** Tracking updates on those shipments — what the carrier, vendor or buyer recorded. */
  shipmentEvents: {
    shipmentId: string;
    code: string;
    description: string;
    location: string | null;
    occurredAt: Date;
  }[];
  /** `arrivedAt` is the truck at the gate — proof of delivery the vendor's OMS may never record. */
  inwards: {
    id: string;
    orderId: string;
    inwardNumber: string;
    status: InwardStatus;
    arrivedAt: Date | null;
  }[];
  /** Issued GRNs only — a draft has not received anything yet. */
  grns: { inwardId: string; grnNumber: string; issuedAt: Date }[];
  iqcTasks: {
    id: string;
    inwardId: string;
    taskNumber: string;
    status: string;
    passedQty: number;
    failedQty: number;
    managerApprovedAt: Date | null;
    inspectedAt: Date | null;
  }[];
  ncrs: {
    iqcTaskId: string;
    ncrNumber: string;
    status: string;
    createdAt: Date;
    closedAt: Date | null;
  }[];
  /**
   * Accepted parts moving into usable stock. IQC approval posts an `iqc_release` sourced to the
   * task; the later put-away is sourced to nothing, so the release is the last stock event that
   * can be traced back to this project.
   */
  stockReleases: { iqcTaskId: string; transactionNo: string | null; postedAt: Date }[];
};

// An order that will never be paid or shipped is not a step on anyone's timeline.
const DEAD_ORDER_STATUSES = ['cancelled', 'expired'] as const;

// A draft shipment has been started but not offered for pickup; a cancelled one never will be.
const DEAD_SHIPMENT_STATUSES = ['draft', 'cancelled'] as const;

type ForwardRow = SourcingTimelineFacts['forwards'][number];
type AcceptedRow = {
  id: string;
  name: string;
  slug: string;
  firstAcceptedAt: Date | null;
};

/**
 * A board service's two reads. Fab and assembly have the same quote tables under two names —
 * one sheet per project, one forwarded offer per org, one accept on the sheet — so one pair of
 * queries serves both.
 */
const boardQuoteReads = (
  db: DbClient,
  sheets: typeof fabQuotes | typeof assemblyQuotes,
  selections: typeof fabQuoteOrgSelections | typeof assemblyQuoteOrgSelections,
) => ({
  // One selection row per org, created on its first forward and re-pointed after that, so its
  // created_at is when that org's price first reached the customer. Un-forwarding clears the
  // offer and keeps the row, so only live ones count.
  forwards: (orgId: string, projectId: string): Promise<ForwardRow[]> =>
    db.orm
      .select({
        vendorOrgId: selections.quotedByOrgId,
        vendorSlug: organizations.slug,
        firstForwardedAt: min(selections.createdAt),
      })
      .from(selections)
      .innerJoin(organizations, eq(organizations.id, selections.quotedByOrgId))
      .where(
        and(
          eq(selections.projectId, projectId),
          eq(selections.orgId, orgId),
          isNotNull(selections.selectedOfferId),
        ),
      )
      .groupBy(selections.quotedByOrgId, organizations.slug),

  // The sheet holds the one accept, and setting it is the only thing that touches the sheet
  // after it is created — so its updated_at is when the quote was accepted. An accept whose
  // forward was since withdrawn charges nothing at checkout, so it is not an accept here.
  accepted: (orgId: string, projectId: string): Promise<AcceptedRow[]> =>
    db.orm
      .select({
        id: organizations.id,
        name: organizations.name,
        slug: organizations.slug,
        firstAcceptedAt: sheets.updatedAt,
      })
      .from(sheets)
      .innerJoin(selections, eq(selections.id, sheets.acceptedOrgSelectionId))
      .innerJoin(organizations, eq(organizations.id, selections.quotedByOrgId))
      .where(
        and(
          eq(sheets.projectId, projectId),
          eq(sheets.orgId, orgId),
          isNotNull(selections.selectedOfferId),
        ),
      ),
});

// Everything from the RFQ to the inspection is keyed on the shared `projects.id`, so every kind
// reads the same tables for it — only how a quote is forwarded and accepted differs.
const quoteReads = (
  db: DbClient,
): Record<
  TimelineProjectType,
  {
    forwards: (orgId: string, projectId: string) => Promise<ForwardRow[]>;
    accepted: (orgId: string, projectId: string) => Promise<AcceptedRow[]>;
  }
> => ({
  component_sourcing: {
    // A withdrawn forward keeps its row with the offer cleared, so only live ones count.
    forwards: (orgId, projectId) =>
      db.orm
        .select({
          vendorOrgId: bomQuoteOrgSelections.quotedByOrgId,
          vendorSlug: organizations.slug,
          firstForwardedAt: min(bomQuoteOrgSelections.createdAt),
        })
        .from(bomQuoteOrgSelections)
        .innerJoin(
          organizations,
          eq(organizations.id, bomQuoteOrgSelections.quotedByOrgId),
        )
        .where(
          and(
            eq(bomQuoteOrgSelections.projectId, projectId),
            eq(bomQuoteOrgSelections.orgId, orgId),
            isNotNull(bomQuoteOrgSelections.selectedOfferId),
          ),
        )
        .groupBy(bomQuoteOrgSelections.quotedByOrgId, organizations.slug),

    // Acceptance has no timestamp of its own; the quote line is touched when it is accepted,
    // so its updated_at is the closest record of the moment.
    accepted: (orgId, projectId) =>
      db.orm
        .select({
          id: organizations.id,
          name: organizations.name,
          slug: organizations.slug,
          firstAcceptedAt: min(bomQuoteLines.updatedAt),
        })
        .from(bomQuoteLines)
        .innerJoin(
          bomQuoteOrgSelections,
          eq(bomQuoteOrgSelections.id, bomQuoteLines.acceptedOrgSelectionId),
        )
        .innerJoin(
          organizations,
          eq(organizations.id, bomQuoteOrgSelections.quotedByOrgId),
        )
        .where(
          and(
            eq(bomQuoteOrgSelections.projectId, projectId),
            eq(bomQuoteOrgSelections.orgId, orgId),
          ),
        )
        .groupBy(organizations.id, organizations.name, organizations.slug),
  },
  pcb_fabrication: boardQuoteReads(db, fabQuotes, fabQuoteOrgSelections),
  pcb_assembly: boardQuoteReads(db, assemblyQuotes, assemblyQuoteOrgSelections),
});

/**
 * Read side of the project timeline, for every kind in TimelineProjectType. Every read is scoped
 * by the CUSTOMER org that owns the project, including the receiving tables: the inward, GRN and
 * IQC rows for a purchase live in the buyer's org, which is the org in the path.
 */
export const createSourcingTimelineRepository = (db: DbClient) => ({
  loadFacts: async (
    orgId: string,
    projectId: string,
    kind: TimelineProjectType = 'component_sourcing',
  ): Promise<SourcingTimelineFacts | undefined> => {
    const [project] = await db.orm
      .select({ createdAt: projects.createdAt, sharedAt: projects.sharedAt })
      .from(projects)
      // The type is the check: a box build id, or a fab id on the assembly route, gets a 404
      // rather than a timeline read off tables that do not describe it.
      .where(
        and(
          eq(projects.id, projectId),
          eq(projects.orgId, orgId),
          eq(projects.type, kind),
        ),
      )
      .limit(1);
    if (!project) return undefined;

    const quotes = quoteReads(db)[kind];
    const [recipients, forwards, accepted, agreements, liveOrders] = await Promise.all([
      db.orm
        .select({
          vendorOrgId: rfqRecipients.vendorOrgId,
          vendorName: organizations.name,
          vendorSlug: organizations.slug,
          status: rfqRecipients.status,
          createdAt: rfqRecipients.createdAt,
          updatedAt: rfqRecipients.updatedAt,
        })
        .from(rfqRecipients)
        .innerJoin(organizations, eq(organizations.id, rfqRecipients.vendorOrgId))
        .where(
          and(eq(rfqRecipients.projectId, projectId), eq(rfqRecipients.orgId, orgId)),
        ),

      quotes.forwards(orgId, projectId),
      quotes.accepted(orgId, projectId),

      db.orm
        .select({
          id: organizations.id,
          name: organizations.name,
          slug: organizations.slug,
          status: poPiAgreements.status,
          poNumber: poPiAgreements.poNumber,
          piNumber: poPiAgreements.piNumber,
          poIssuedAt: poPiAgreements.poIssuedAt,
          poRespondedAt: poPiAgreements.poRespondedAt,
          piIssuedAt: poPiAgreements.piIssuedAt,
          piRespondedAt: poPiAgreements.piRespondedAt,
        })
        .from(poPiAgreements)
        .innerJoin(organizations, eq(organizations.id, poPiAgreements.vendorOrgId))
        .where(
          and(
            eq(poPiAgreements.projectId, projectId),
            eq(poPiAgreements.customerOrgId, orgId),
          ),
        ),

      db.orm
        .select({
          id: orders.id,
          sellerOrgId: orders.sellerOrgId,
          orderNumber: orders.orderNumber,
          totalAmount: orders.totalAmount,
          currency: orders.currency,
          createdAt: orders.createdAt,
          paymentStatus: orders.paymentStatus,
          fulfilmentStatus: orders.fulfilmentStatus,
        })
        .from(orders)
        .where(
          and(
            eq(orders.projectId, projectId),
            eq(orders.orgId, orgId),
            notInArray(orders.status, [...DEAD_ORDER_STATUSES]),
          ),
        ),
    ]);

    const orderIds = liveOrders.map((o) => o.id);
    const [installmentRows, capturedRows, shipmentRows, orderInwards] =
      orderIds.length === 0
        ? [[], [], [], []]
        : await Promise.all([
            db.orm
              .select({
                id: orderInstallments.id,
                orderId: orderInstallments.orderId,
                sequence: orderInstallments.sequence,
                label: orderInstallments.label,
                amount: orderInstallments.amount,
                status: orderInstallments.status,
                dueDate: orderInstallments.dueDate,
              })
              .from(orderInstallments)
              .where(inArray(orderInstallments.orderId, orderIds)),
            db.orm
              .select({
                orderId: payments.orderId,
                installmentId: payments.installmentId,
                amount: payments.amount,
                capturedAt: payments.capturedAt,
              })
              .from(payments)
              .where(
                and(
                  inArray(payments.orderId, orderIds),
                  eq(payments.status, 'captured'),
                  isNotNull(payments.capturedAt),
                ),
              ),
            db.orm
              .select({
                id: shipments.id,
                orderId: shipments.orderId,
                shipmentNumber: shipments.shipmentNumber,
                carrier: shipments.carrier,
                trackingNumber: shipments.trackingNumber,
                readyAt: shipments.readyAt,
                dispatchedAt: shipments.dispatchedAt,
                expectedDeliveryAt: shipments.expectedDeliveryAt,
                deliveredAt: shipments.deliveredAt,
              })
              .from(shipments)
              .where(
                and(
                  inArray(shipments.orderId, orderIds),
                  notInArray(shipments.status, [...DEAD_SHIPMENT_STATUSES]),
                ),
              ),
            db.orm
              .select({
                id: inwards.id,
                orderId: inwards.orderId,
                inwardNumber: inwards.inwardNumber,
                status: inwards.status,
                arrivedAt: inwards.arrivedAt,
              })
              .from(inwards)
              .where(
                and(
                  inArray(inwards.orderId, orderIds),
                  eq(inwards.orgId, orgId),
                  ne(inwards.status, 'cancelled'),
                ),
              ),
          ]);

    const shipmentIds = shipmentRows.map((s) => s.id);
    const inwardIds = orderInwards.map((i) => i.id);
    const [trackingRows, issuedGrns, tasks] = await Promise.all([
      shipmentIds.length === 0
        ? []
        : db.orm
            .select({
              shipmentId: shipmentEvents.shipmentId,
              code: shipmentEvents.code,
              description: shipmentEvents.description,
              location: shipmentEvents.location,
              occurredAt: shipmentEvents.occurredAt,
            })
            .from(shipmentEvents)
            .where(inArray(shipmentEvents.shipmentId, shipmentIds)),
      inwardIds.length === 0
        ? []
        : // There is no issued_at; an issued GRN is not edited again, so updated_at is when
          // it was issued.
          db.orm
            .select({
              inwardId: grns.inwardId,
              grnNumber: grns.grnNumber,
              issuedAt: grns.updatedAt,
            })
            .from(grns)
            .where(
              and(
                inArray(grns.inwardId, inwardIds),
                eq(grns.orgId, orgId),
                eq(grns.status, 'issued'),
              ),
            ),
      inwardIds.length === 0
        ? []
        : db.orm
            .select({
              id: iqcTasks.id,
              inwardId: grns.inwardId,
              taskNumber: iqcTasks.taskNumber,
              status: iqcTasks.status,
              passedQty: iqcTasks.passedQty,
              failedQty: iqcTasks.failedQty,
              managerApprovedAt: iqcTasks.managerApprovedAt,
              inspectedAt: iqcTasks.inspectedAt,
            })
            .from(iqcTasks)
            .innerJoin(grnLines, eq(grnLines.id, iqcTasks.grnLineId))
            .innerJoin(grns, eq(grns.id, grnLines.grnId))
            .where(
              and(
                inArray(grns.inwardId, inwardIds),
                eq(iqcTasks.orgId, orgId),
                eq(grns.status, 'issued'),
              ),
            ),
    ]);

    const taskIds = tasks.map((t) => t.id);
    const [taskNcrs, releases] =
      taskIds.length === 0
        ? [[], []]
        : await Promise.all([
            db.orm
              .select({
                iqcTaskId: ncrs.iqcTaskId,
                ncrNumber: ncrs.ncrNumber,
                status: ncrs.status,
                createdAt: ncrs.createdAt,
                closedAt: ncrs.closedAt,
              })
              .from(ncrs)
              .where(and(inArray(ncrs.iqcTaskId, taskIds), eq(ncrs.orgId, orgId))),
            db.orm
              .select({
                iqcTaskId: stockTransactions.sourceId,
                transactionNo: stockTransactions.transactionNo,
                postedAt: stockTransactions.postedAt,
              })
              .from(stockTransactions)
              .where(
                and(
                  eq(stockTransactions.orgId, orgId),
                  eq(stockTransactions.sourceType, 'iqc_task'),
                  eq(stockTransactions.kind, 'iqc_release'),
                  inArray(stockTransactions.sourceId, taskIds),
                ),
              ),
          ]);

    // The per-order roll-ups the stage rules read, taken from the same rows the events use.
    const lastCapturedAt = (orderId: string) =>
      capturedRows
        .filter((p) => p.orderId === orderId)
        .reduce<Date | null>(
          (a, p) => (p.capturedAt && (!a || p.capturedAt > a) ? p.capturedAt : a),
          null,
        );
    const firstOf = (
      orderId: string,
      pick: (s: (typeof shipmentRows)[number]) => Date | null,
    ) =>
      shipmentRows
        .filter((s) => s.orderId === orderId)
        .map(pick)
        .reduce<Date | null>((a, d) => (d && (!a || d < a) ? d : a), null);
    const lastOf = (
      orderId: string,
      pick: (s: (typeof shipmentRows)[number]) => Date | null,
    ) =>
      shipmentRows
        .filter((s) => s.orderId === orderId)
        .map(pick)
        .reduce<Date | null>((a, d) => (d && (!a || d > a) ? d : a), null);

    return {
      project,
      recipients,
      forwards,
      accepted: accepted.map((a) => ({
        vendorOrg: { id: a.id, name: a.name },
        vendorSlug: a.slug,
        firstAcceptedAt: a.firstAcceptedAt,
      })),
      agreements: agreements.map((a) => ({
        vendorOrg: { id: a.id, name: a.name },
        vendorSlug: a.slug,
        status: a.status,
        poNumber: a.poNumber,
        piNumber: a.piNumber,
        poIssuedAt: a.poIssuedAt,
        poRespondedAt: a.poRespondedAt,
        piIssuedAt: a.piIssuedAt,
        piRespondedAt: a.piRespondedAt,
      })),
      orders: liveOrders.map((o) => ({
        ...o,
        lastCapturedAt: lastCapturedAt(o.id),
        firstReadyAt: firstOf(o.id, (s) => s.readyAt),
        firstDispatchedAt: firstOf(o.id, (s) => s.dispatchedAt),
        lastDeliveredAt: lastOf(o.id, (s) => s.deliveredAt),
      })),
      installments: installmentRows,
      // The filter requires capturedAt, so it is never null here.
      payments: capturedRows.flatMap((p) =>
        p.capturedAt ? [{ ...p, capturedAt: p.capturedAt }] : [],
      ),
      shipments: shipmentRows,
      shipmentEvents: trackingRows,
      // The filter is inArray on order ids, so a null order_id cannot come back here.
      inwards: orderInwards.flatMap((i) =>
        i.orderId ? [{ ...i, orderId: i.orderId }] : [],
      ),
      grns: issuedGrns,
      iqcTasks: tasks,
      ncrs: taskNcrs.flatMap((n) =>
        n.iqcTaskId ? [{ ...n, iqcTaskId: n.iqcTaskId }] : [],
      ),
      // Filtered on source_type = iqc_task, so the source id is always the task.
      stockReleases: releases.flatMap((r) =>
        r.iqcTaskId ? [{ ...r, iqcTaskId: r.iqcTaskId }] : [],
      ),
    };
  },
});

export type SourcingTimelineRepository = ReturnType<
  typeof createSourcingTimelineRepository
>;
