import {
  DISTRIBUTOR_ORG_SLUGS,
  ELECBITS_ORG_SLUG,
  SOURCING_JOURNEY_STEPS,
  type SourcingJourneyEventCode,
  type SourcingJourneyStep,
  type SourcingStageState,
  type SourcingTimelineStage,
} from '../../shared/constants/constants.js';
import type { SourcingTimelineFacts } from './sourcing.timeline.repository.js';
import type { SourcingTimeline } from './sourcing.types.js';

/**
 * The customer's order-tracker view of a sourcing project: five steps, each with the events that
 * make it up — who the RFQ went to and when each quoted, whose quote was accepted and its PO/PI,
 * how the bill was split and what was paid, and every shipment, tracking update, gate entry,
 * GRN, inspection and stock posting after that. Pure, like the stage rules it sits beside: it
 * reads the same facts and the same stages, so the tracker cannot disagree with the timeline.
 */

type Journey = SourcingTimeline['journey'];
type JourneyEvent = Journey[number]['events'][number];
type Stop = {
  stage: SourcingTimelineStage;
  state: SourcingStageState;
  at: string | null;
};

// Shipment events that only restate a column already turned into its own event, or are an edit.
const RESTATED_TRACKING_CODES = [
  'created',
  'updated',
  'ready',
  'dispatched',
  'delivered',
];

// An IQC task in either state has a verdict; anything else is still being inspected.
const IQC_VERDICTS = ['approved', 'rejected'];

const iso = (at: Date | null | undefined): string | null => at?.toISOString() ?? null;

const event = (
  code: SourcingJourneyEventCode,
  fields: Partial<Omit<JourneyEvent, 'code'>> = {},
): JourneyEvent => ({
  code,
  at: null,
  done: true,
  vendorOrg: null,
  reference: null,
  amount: null,
  currency: null,
  detail: null,
  location: null,
  ...fields,
});

// Dated events first, oldest first; undated (still to happen) after them, in the order given.
const chronological = (events: JourneyEvent[]): JourneyEvent[] =>
  events
    .map((e, i) => ({ e, i }))
    .sort((a, b) => {
      if (a.e.at && b.e.at) return a.e.at.localeCompare(b.e.at) || a.i - b.i;
      if (a.e.at) return -1;
      if (b.e.at) return 1;
      return a.i - b.i;
    })
    .map(({ e }) => e);

export const buildSourcingJourney = (
  facts: SourcingTimelineFacts,
  stages: Stop[],
): Journey => {
  const stage = (s: SourcingTimelineStage) => stages.find((x) => x.stage === s);
  const reached = (s: SourcingTimelineStage) => stage(s)?.state === 'completed';

  // Every org a fact can name, so an event can say who without a second read.
  const names = new Map<string, string>();
  for (const r of facts.recipients) names.set(r.vendorOrgId, r.vendorName);
  for (const a of facts.accepted) names.set(a.vendorOrg.id, a.vendorOrg.name);
  for (const a of facts.agreements) names.set(a.vendorOrg.id, a.vendorOrg.name);
  const org = (id: string) => ({ id, name: names.get(id) ?? 'Vendor' });

  // ── RFQ: the platform first, then everyone else it went to ────────────────
  const rfqTo = facts.recipients
    // The distributors price automatically; nobody sent them an RFQ.
    .filter((r) => !(DISTRIBUTOR_ORG_SLUGS as readonly string[]).includes(r.vendorSlug))
    .sort(
      (a, b) =>
        Number(b.vendorSlug === ELECBITS_ORG_SLUG) -
          Number(a.vendorSlug === ELECBITS_ORG_SLUG) ||
        a.createdAt.getTime() - b.createdAt.getTime(),
    );
  const rfqEvents = rfqTo.flatMap((r) => {
    const forward = facts.forwards.find((f) => f.vendorOrgId === r.vendorOrgId);
    const quoted = Boolean(forward) || r.status !== 'pending';
    return [
      event('rfq_sent', { at: iso(r.createdAt), vendorOrg: org(r.vendorOrgId) }),
      event(quoted ? 'quote_received' : 'quote_pending', {
        at: quoted ? iso(forward?.firstForwardedAt ?? r.updatedAt) : null,
        done: quoted,
        vendorOrg: org(r.vendorOrgId),
      }),
    ];
  });

  // ── Quote accepted, and the PO / PI that follows each acceptance ──────────
  const quoteEvents = facts.accepted.flatMap((a) => {
    const agreement = facts.agreements.find((g) => g.vendorOrg.id === a.vendorOrg.id);
    const vendorOrg = a.vendorOrg;
    const events = [event('quote_accepted', { at: iso(a.firstAcceptedAt), vendorOrg })];
    if (!agreement || agreement.status === 'cancelled') return events;

    const s = agreement.status;
    events.push(
      event('po_issued', {
        at: iso(agreement.poIssuedAt),
        vendorOrg,
        reference: agreement.poNumber,
      }),
    );
    if (s === 'po_rejected') {
      events.push(event('po_rejected', { at: iso(agreement.poRespondedAt), vendorOrg }));
      return events;
    }
    const poAccepted = s !== 'po_issued';
    events.push(
      event('po_accepted', {
        at: poAccepted ? iso(agreement.poRespondedAt) : null,
        done: poAccepted,
        vendorOrg,
      }),
    );
    if (!poAccepted) return events;

    const piIssued = s === 'pi_issued' || s === 'pi_accepted' || s === 'pi_rejected';
    events.push(
      event('pi_issued', {
        at: piIssued ? iso(agreement.piIssuedAt) : null,
        done: piIssued,
        vendorOrg,
        reference: piIssued ? agreement.piNumber : null,
      }),
    );
    if (s === 'pi_rejected') {
      events.push(event('pi_rejected', { at: iso(agreement.piRespondedAt), vendorOrg }));
    } else if (piIssued) {
      const piAccepted = s === 'pi_accepted';
      events.push(
        event('pi_accepted', {
          at: piAccepted ? iso(agreement.piRespondedAt) : null,
          done: piAccepted,
          vendorOrg,
        }),
      );
    }
    return events;
  });

  // ── Payment: the order, how its bill is split, and each instalment paid ───
  const paymentEvents = facts.orders.flatMap((o) => {
    const vendorOrg = org(o.sellerOrgId);
    const split = facts.installments
      .filter((i) => i.orderId === o.id && i.status !== 'cancelled')
      .sort((a, b) => a.sequence - b.sequence);
    return [
      event('order_placed', {
        at: iso(o.createdAt),
        vendorOrg,
        reference: o.orderNumber,
        amount: o.totalAmount,
        currency: o.currency,
        detail: split.length > 1 ? `Split into ${split.length} instalments` : null,
      }),
      ...split.map((i) => {
        const paidAt = facts.payments
          .filter((p) => p.installmentId === i.id)
          .reduce<Date | null>(
            (a, p) => (!a || p.capturedAt > a ? p.capturedAt : a),
            null,
          );
        const isPaid = i.status === 'paid';
        return event(isPaid ? 'installment_paid' : 'installment_due', {
          at: isPaid ? iso(paidAt) : null,
          done: isPaid,
          vendorOrg,
          reference: `${i.sequence} of ${split.length}`,
          amount: i.amount,
          currency: o.currency,
          detail: i.label,
          // A due date is a promise, not a moment — shown as text, not as the event's time.
          location: !isPaid && i.dueDate ? `Due ${i.dueDate}` : null,
        });
      }),
    ];
  });

  // ── Delivered: shipments, tracking, the gate, GRN, inspection, stock ──────
  const deliveryEvents = facts.orders.flatMap((o) => {
    const vendorOrg = org(o.sellerOrgId);
    const shipped = facts.shipments.filter((s) => s.orderId === o.id);
    const receipts = facts.inwards.filter((i) => i.orderId === o.id);
    const receiptIds = new Set(receipts.map((r) => r.id));
    const tasks = facts.iqcTasks.filter((t) => receiptIds.has(t.inwardId));
    const taskIds = new Set(tasks.map((t) => t.id));

    return [
      ...shipped.flatMap((s) => {
        const carrierLine =
          [s.carrier, s.trackingNumber].filter(Boolean).join(' · ') || null;
        return [
          ...(s.readyAt
            ? [
                event('shipment_ready', {
                  at: iso(s.readyAt),
                  vendorOrg,
                  reference: s.shipmentNumber,
                }),
              ]
            : []),
          ...(s.dispatchedAt
            ? [
                event('shipment_dispatched', {
                  at: iso(s.dispatchedAt),
                  vendorOrg,
                  reference: s.shipmentNumber,
                  detail: carrierLine,
                }),
              ]
            : []),
          ...facts.shipmentEvents
            .filter(
              (e) => e.shipmentId === s.id && !RESTATED_TRACKING_CODES.includes(e.code),
            )
            .map((e) =>
              event('shipment_tracking', {
                at: iso(e.occurredAt),
                vendorOrg,
                reference: s.shipmentNumber,
                detail: e.description,
                location: e.location,
              }),
            ),
          ...(s.deliveredAt
            ? [
                event('shipment_delivered', {
                  at: iso(s.deliveredAt),
                  vendorOrg,
                  reference: s.shipmentNumber,
                }),
              ]
            : s.dispatchedAt && s.expectedDeliveryAt
              ? [
                  event('shipment_expected', {
                    done: false,
                    vendorOrg,
                    reference: s.shipmentNumber,
                    location: `Expected by ${s.expectedDeliveryAt.toISOString().slice(0, 10)}`,
                  }),
                ]
              : []),
        ];
      }),
      ...receipts.flatMap((r) =>
        r.arrivedAt
          ? [
              event('gate_entry', {
                at: iso(r.arrivedAt),
                vendorOrg,
                reference: r.inwardNumber,
              }),
            ]
          : [],
      ),
      ...facts.grns
        .filter((g) => receiptIds.has(g.inwardId))
        .map((g) =>
          event('grn_issued', { at: iso(g.issuedAt), vendorOrg, reference: g.grnNumber }),
        ),
      ...tasks
        .filter((t) => IQC_VERDICTS.includes(t.status))
        .map((t) =>
          event(t.status === 'approved' ? 'iqc_passed' : 'iqc_failed', {
            at: iso(t.managerApprovedAt ?? t.inspectedAt),
            vendorOrg,
            reference: t.taskNumber,
            detail: `${t.passedQty} passed · ${t.failedQty} failed`,
          }),
        ),
      ...facts.ncrs
        .filter((n) => taskIds.has(n.iqcTaskId))
        .flatMap((n) => [
          event('ncr_raised', {
            at: iso(n.createdAt),
            vendorOrg,
            reference: n.ncrNumber,
          }),
          ...(n.status === 'closed'
            ? [
                event('ncr_closed', {
                  at: iso(n.closedAt),
                  vendorOrg,
                  reference: n.ncrNumber,
                }),
              ]
            : []),
        ]),
      ...facts.stockReleases
        .filter((r) => taskIds.has(r.iqcTaskId))
        .map((r) =>
          event('stock_added', {
            at: iso(r.postedAt),
            vendorOrg,
            reference: r.transactionNo,
          }),
        ),
    ];
  });

  // ── The five steps, each done when the timeline's stage for it is ─────────
  const rfqSentAt = rfqTo
    .map((r) => r.createdAt)
    .sort((a, b) => a.getTime() - b.getTime())[0];
  const steps: Record<
    SourcingJourneyStep,
    { done: boolean; at: string | null; events: JourneyEvent[] }
  > = {
    PROJECT_CREATED: {
      done: true,
      at: iso(facts.project.createdAt),
      events: [event('project_created', { at: iso(facts.project.createdAt) })],
    },
    RFQ_SENT: {
      // Sent the moment it is created — the platform is a recipient of every project — and
      // done once a quote is back, which is what the customer is waiting on here.
      done:
        reached('ELECBITS_QUOTE') ||
        reached('VENDOR_QUOTES') ||
        reached('QUOTE_ACCEPTED'),
      at: iso(rfqSentAt),
      events: rfqEvents,
    },
    QUOTE_ACCEPTED: {
      // Done once a PI is accepted: accepting a quote is the start of this step, not its end.
      done: reached('PO_PI'),
      at: stage('QUOTE_ACCEPTED')?.at ?? null,
      events: quoteEvents,
    },
    PAYMENT: {
      done: reached('PAYMENT'),
      at: stage('PAYMENT')?.at ?? null,
      events: chronological(paymentEvents),
    },
    DELIVERED: {
      done: reached('COMPLETED'),
      at: stage('COMPLETED')?.at ?? null,
      // Delivery done closes the step, after the last thing that happened in it — the stock
      // posting lands a moment after the inspection that completes the stage.
      events: (() => {
        const ordered = chronological(deliveryEvents);
        if (!reached('COMPLETED')) return ordered;
        const lastAt = [...ordered].reverse().find((e) => e.at)?.at ?? null;
        const doneAt = stage('COMPLETED')?.at ?? null;
        return [
          ...ordered,
          event('delivery_done', {
            at: lastAt && doneAt && lastAt > doneAt ? lastAt : doneAt,
          }),
        ];
      })(),
    },
  };

  const firstOpen = SOURCING_JOURNEY_STEPS.findIndex((s) => !steps[s].done);
  return SOURCING_JOURNEY_STEPS.map((step, i) => ({
    step,
    state: steps[step].done ? 'completed' : i === firstOpen ? 'current' : 'pending',
    at: steps[step].done ? steps[step].at : null,
    events: steps[step].events,
  }));
};
