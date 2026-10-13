import {
  DISTRIBUTOR_ORG_SLUGS,
  ELECBITS_ORG_SLUG,
  SOURCING_SELLER_VIEW_STAGES,
  SOURCING_VENDOR_STAGES,
  type OrderFulfilmentStatus,
  type PoPiStatus,
  type RfqRecipientStatus,
  type SourcingSellerViewStage,
  type SourcingStageState,
  type SourcingTimelineStage,
  type SourcingVendorMilestone,
  type SourcingVendorStage,
} from '../../shared/constants/constants.js';
import { buildSourcingJourney } from './sourcing.journey.js';
import type { SourcingTimelineFacts } from './sourcing.timeline.repository.js';
import type { SourcingTimeline, VendorSourcingTimeline } from './sourcing.types.js';

/**
 * Derives a component-sourcing project's timeline from the facts other tables own. Pure: no
 * I/O, no clock, so the same records always produce the same timeline.
 *
 * The one rule every rail follows: a stage is reached when its record says so, the stage after
 * the FURTHEST reached one is current, and an unreached stage before that point is skipped —
 * which is how an optional RFQ, or a quote accepted before the platform finished pricing, reads
 * without a special case for either.
 */

type Fact<S> = { stage: S; reached: boolean; at: Date | null };
type Stop<S> = { stage: S; state: SourcingStageState; at: string | null };
type VendorEntry = SourcingTimeline['vendors'][number];

// A forward counts as a quote; an acceptance is a quote the customer has since taken.
const QUOTED: readonly RfqRecipientStatus[] = ['submitted', 'accepted'];

// Everything has left the seller. Partial delivery or receipt is past that point too.
const DISPATCHED: readonly OrderFulfilmentStatus[] = [
  'dispatched',
  'partially_delivered',
  'delivered',
  'partially_received',
  'received',
];

// Past delivery from the buyer's side. `partially_received` is included because receiving only
// starts once the goods are at the door.
const DELIVERED: readonly OrderFulfilmentStatus[] = [
  'delivered',
  'partially_received',
  'received',
];

// The agreement statuses each PO/PI step has been passed in. A rejection holds the track at the
// step that was refused — `po_rejected` waits on PO acceptance, `pi_rejected` on a new PI.
const PO_ACCEPTED_OR_LATER: readonly PoPiStatus[] = [
  'po_accepted',
  'pi_issued',
  'pi_accepted',
  'pi_rejected',
];
const PI_ISSUED_OR_LATER: readonly PoPiStatus[] = ['pi_issued', 'pi_accepted'];

// An IQC task in either of these needs nothing more from the inspector; a rejection that still
// needs action shows up as an open NCR instead.
const IQC_SETTLED = ['approved', 'rejected'];

const isPlatformSlug = (slug: string): boolean => slug === ELECBITS_ORG_SLUG;

// The customer's own vendors: everyone they could have shared with, minus the recipients every
// project gets by default.
const isOwnVendorSlug = (slug: string): boolean =>
  !isPlatformSlug(slug) && !(DISTRIBUTOR_ORG_SLUGS as readonly string[]).includes(slug);

const iso = (at: Date | null): string | null => at?.toISOString() ?? null;

const earliest = (dates: (Date | null)[]): Date | null =>
  dates.reduce<Date | null>((a, d) => (d && (!a || d < a) ? d : a), null);

const latest = (dates: (Date | null)[]): Date | null =>
  dates.reduce<Date | null>((a, d) => (d && (!a || d > a) ? d : a), null);

const toRail = <S>(facts: Fact<S>[]): Stop<S>[] => {
  // findLastIndex is ES2023; the lib here is ES2022.
  const furthest = facts.reduce((last, f, i) => (f.reached ? i : last), -1);
  return facts.map((f, i) => ({
    stage: f.stage,
    state: f.reached
      ? 'completed'
      : i < furthest
        ? 'skipped'
        : i === furthest + 1
          ? 'current'
          : 'pending',
    at: f.reached ? iso(f.at) : null,
  }));
};

const currentOf = <S>(rail: Stop<S>[]): S | null =>
  rail.find((s) => s.state === 'current')?.stage ?? null;

type Reached = { reached: boolean; at: Date | null };

/**
 * One seller's movement, step by step. The coarse stages on the project rail are read off these,
 * so the vendor view and the customer view can never disagree about where a seller is.
 */
const vendorMilestones = (
  facts: SourcingTimelineFacts,
  vendorOrgId: string,
): Record<SourcingVendorMilestone, Reached> => {
  const agreement = facts.agreements.find((a) => a.vendorOrg.id === vendorOrgId);
  const order = facts.orders.find((o) => o.sellerOrgId === vendorOrgId);

  const receipts = order ? facts.inwards.filter((i) => i.orderId === order.id) : [];
  const receiptIds = new Set(receipts.map((i) => i.id));
  const grnsHere = facts.grns.filter((g) => receiptIds.has(g.inwardId));
  // Every receipt for the order closed out with a GRN — one GRN on one of two trucks is not
  // the goods received.
  const inwardDone =
    Boolean(order && DISPATCHED.includes(order.fulfilmentStatus)) &&
    receipts.length > 0 &&
    receipts.every(
      (r) => r.status === 'completed' && grnsHere.some((g) => g.inwardId === r.id),
    );
  const inwardAt = latest(grnsHere.map((g) => g.issuedAt));

  const fulfilment = order?.fulfilmentStatus;
  // Everything on the order has left the seller. Delivery, gate entry and the GRN wait on this:
  // the first of two trucks arriving is not the order received.
  const allDispatched = Boolean(fulfilment && DISPATCHED.includes(fulfilment));

  // The truck at the gate. Receiving never writes back to the shipment, so a vendor that does
  // not mark its shipment delivered in OMS would otherwise hold the track at dispatch while the
  // goods sit in the buyer's quarantine area.
  const arrivals = receipts.flatMap((r) => (r.arrivedAt ? [r.arrivedAt] : []));
  const allArrived =
    allDispatched && receipts.length > 0 && arrivals.length === receipts.length;

  const tasks = facts.iqcTasks.filter((t) => receiptIds.has(t.inwardId));
  const taskIds = new Set(tasks.map((t) => t.id));
  const ncrsHere = facts.ncrs.filter((n) => taskIds.has(n.iqcTaskId));
  // No tasks at all means the org inspects nothing on these parts, so quality is done when
  // receiving is.
  const qualityDone =
    inwardDone &&
    tasks.every((t) => IQC_SETTLED.includes(t.status)) &&
    ncrsHere.every((n) => n.status === 'closed');
  const qualityAt =
    latest([
      ...tasks.map((t) => t.managerApprovedAt ?? t.inspectedAt),
      ...ncrsHere.map((n) => n.closedAt),
    ]) ?? inwardAt;

  const status = agreement?.status;
  const isLive = Boolean(agreement && status !== 'cancelled');

  return {
    PO_ISSUED: { reached: isLive, at: agreement?.poIssuedAt ?? null },
    PO_ACCEPTED: {
      reached: Boolean(status && PO_ACCEPTED_OR_LATER.includes(status)),
      at: agreement?.poRespondedAt ?? null,
    },
    PI_ISSUED: {
      reached: Boolean(status && PI_ISSUED_OR_LATER.includes(status)),
      at: agreement?.piIssuedAt ?? null,
    },
    PI_ACCEPTED: {
      reached: status === 'pi_accepted',
      at: agreement?.piRespondedAt ?? null,
    },
    // Checkout writes the order live; an order that died is filtered out before it gets here.
    ORDER_PLACED: { reached: Boolean(order), at: order?.createdAt ?? null },
    PAID: { reached: order?.paymentStatus === 'paid', at: order?.lastCapturedAt ?? null },
    // The vendor has packed something and offered it for pickup. Dispatch implies it.
    READY_TO_DISPATCH: {
      reached: Boolean(order?.firstReadyAt) || allDispatched,
      at: order?.firstReadyAt ?? order?.firstDispatchedAt ?? null,
    },
    DISPATCHED: { reached: allDispatched, at: order?.firstDispatchedAt ?? null },
    DELIVERED: {
      reached: Boolean(fulfilment && DELIVERED.includes(fulfilment)) || allArrived,
      at: order?.lastDeliveredAt ?? latest(arrivals),
    },
    // Gate entry: every receipt for the order has its truck recorded at the door.
    GATE_ENTRY: { reached: allArrived, at: latest(arrivals) },
    GRN_ISSUED: { reached: inwardDone, at: inwardAt },
    QUALITY_CLEARED: { reached: qualityDone, at: qualityAt },
  };
};

// The milestone that closes each project-rail stage. PO/PI is done at PI acceptance; every step
// after it is one milestone of the same name.
const STAGE_CLOSED_BY: Record<SourcingVendorStage, SourcingVendorMilestone> = {
  PO_PI: 'PI_ACCEPTED',
  ORDER_PLACED: 'ORDER_PLACED',
  PAYMENT: 'PAID',
  READY_TO_DISPATCH: 'READY_TO_DISPATCH',
  DISPATCHED: 'DISPATCHED',
  DELIVERED: 'DELIVERED',
  GATE_ENTRY: 'GATE_ENTRY',
  GRN_ISSUED: 'GRN_ISSUED',
  QUALITY: 'QUALITY_CLEARED',
};

export const deriveSourcingTimeline = (
  projectId: string,
  facts: SourcingTimelineFacts,
): SourcingTimeline => {
  // A track per seller the customer is buying from — accepted lines, or an agreement that
  // outlived them. Platform first: it is on every project, and its track is the one most
  // customers watch.
  const sellers = new Map<string, { id: string; name: string; slug: string }>();
  for (const a of facts.accepted)
    sellers.set(a.vendorOrg.id, { ...a.vendorOrg, slug: a.vendorSlug });
  for (const a of facts.agreements)
    sellers.set(a.vendorOrg.id, { ...a.vendorOrg, slug: a.vendorSlug });

  const tracks = [...sellers.values()]
    .sort(
      (a, b) =>
        Number(isPlatformSlug(b.slug)) - Number(isPlatformSlug(a.slug)) ||
        a.name.localeCompare(b.name),
    )
    .map((seller) => {
      const milestones = vendorMilestones(facts, seller.id);
      const byStage = Object.fromEntries(
        SOURCING_VENDOR_STAGES.map((stage) => [
          stage,
          milestones[STAGE_CLOSED_BY[stage]],
        ]),
      ) as Record<SourcingVendorStage, Reached>;
      return { byStage };
    });

  // Everyone the RFQ went to, plus any seller bought from that was not a recipient. The
  // distributors are left out: they are priced automatically, never sent an RFQ by anyone.
  const people = new Map<string, { id: string; name: string; slug: string }>();
  for (const r of facts.recipients)
    if (isPlatformSlug(r.vendorSlug) || isOwnVendorSlug(r.vendorSlug))
      people.set(r.vendorOrgId, {
        id: r.vendorOrgId,
        name: r.vendorName,
        slug: r.vendorSlug,
      });
  for (const s of sellers.values()) people.set(s.id, s);

  const vendors = [...people.values()]
    .sort(
      (a, b) =>
        Number(isPlatformSlug(b.slug)) - Number(isPlatformSlug(a.slug)) ||
        a.name.localeCompare(b.name),
    )
    .map((person): VendorEntry => {
      const recipient = facts.recipients.find((r) => r.vendorOrgId === person.id);
      return {
        vendorOrg: { id: person.id, name: person.name },
        isPlatform: isPlatformSlug(person.slug),
        rfqStatus: recipient?.status ?? null,
        sharedAt: iso(recipient?.createdAt ?? null),
        ...sellerJourney(facts, person.id),
      };
    });

  // A seller has quoted once its first price reaches the customer — not once every line has
  // settled, which is when its recipient row flips. The status still counts, for a recipient
  // whose forwards were all withdrawn after it quoted.
  const platformForward = facts.forwards.find((f) => isPlatformSlug(f.vendorSlug));
  const platformRecipient = facts.recipients.find((r) => isPlatformSlug(r.vendorSlug));
  const platformQuoted =
    Boolean(platformForward) ||
    Boolean(platformRecipient && QUOTED.includes(platformRecipient.status));

  const ownForwards = facts.forwards.filter((f) => isOwnVendorSlug(f.vendorSlug));
  const ownQuotedRecipients = facts.recipients.filter(
    (r) => isOwnVendorSlug(r.vendorSlug) && QUOTED.includes(r.status),
  );

  // The project rail reports the furthest any seller has got (the per-seller detail is in
  // `vendors`), dated by whoever got there first.
  const anyTrack = (stage: SourcingVendorStage): Fact<SourcingVendorStage> => {
    const done = tracks.filter((t) => t.byStage[stage].reached);
    return {
      stage,
      reached: done.length > 0,
      at: earliest(done.map((t) => t.byStage[stage].at)),
    };
  };

  const projectFacts: Fact<SourcingTimelineStage>[] = [
    { stage: 'PROJECT_CREATED', reached: true, at: facts.project.createdAt },
    {
      stage: 'ELECBITS_QUOTE',
      reached: platformQuoted,
      // The first forward is when the quote reached the customer. The recipient's updated_at is
      // only a fallback: it moves on every later status change.
      at: platformForward?.firstForwardedAt ?? platformRecipient?.updatedAt ?? null,
    },
    {
      stage: 'RFQ_SENT',
      reached: facts.project.sharedAt !== null,
      at: facts.project.sharedAt,
    },
    {
      stage: 'VENDOR_QUOTES',
      reached: ownForwards.length > 0 || ownQuotedRecipients.length > 0,
      at:
        earliest(ownForwards.map((f) => f.firstForwardedAt)) ??
        earliest(ownQuotedRecipients.map((r) => r.updatedAt)),
    },
    {
      stage: 'QUOTE_ACCEPTED',
      reached: facts.accepted.length > 0,
      at: earliest(facts.accepted.map((a) => a.firstAcceptedAt)),
    },
    ...SOURCING_VENDOR_STAGES.map(anyTrack),
    {
      // Not "furthest any seller has got": a project is complete only when every seller's
      // goods are in and through inspection.
      stage: 'COMPLETED',
      reached: tracks.length > 0 && tracks.every((t) => t.byStage.QUALITY.reached),
      at: latest(tracks.map((t) => t.byStage.QUALITY.at)),
    },
  ];

  const stages = toRail(projectFacts);
  return {
    projectId,
    currentStage: currentOf(stages) ?? 'COMPLETED',
    stages,
    vendors,
    journey: buildSourcingJourney(facts, stages),
  };
};

/**
 * One seller's journey, from the RFQ arriving to its goods clearing inspection. Everything here
 * is about this seller alone — its share, its forwards, its accepted lines, its PO and goods.
 */
function sellerJourney(
  facts: SourcingTimelineFacts,
  vendorOrgId: string,
): Omit<VendorSourcingTimeline, 'projectId'> {
  const recipient = facts.recipients.find((r) => r.vendorOrgId === vendorOrgId);
  const forward = facts.forwards.find((f) => f.vendorOrgId === vendorOrgId);
  const accepted = facts.accepted.find((a) => a.vendorOrg.id === vendorOrgId);

  const byStage: Record<SourcingSellerViewStage, Reached> = {
    // The gate only lets a recipient this far, so the share always exists; the guard is for the
    // type, not a case that happens.
    RFQ_RECEIVED: { reached: Boolean(recipient), at: recipient?.createdAt ?? null },
    // Same rule as the customer rail: the first forward is the quote, whatever the row says.
    QUOTE_SUBMITTED: {
      reached:
        Boolean(forward) || Boolean(recipient && QUOTED.includes(recipient.status)),
      at: forward?.firstForwardedAt ?? recipient?.updatedAt ?? null,
    },
    QUOTE_ACCEPTED: { reached: Boolean(accepted), at: accepted?.firstAcceptedAt ?? null },
    ...vendorMilestones(facts, vendorOrgId),
  };

  const stages = toRail(
    SOURCING_SELLER_VIEW_STAGES.map((stage) => ({ stage, ...byStage[stage] })),
  );
  return {
    poPiStatus:
      facts.agreements.find((a) => a.vendorOrg.id === vendorOrgId)?.status ?? null,
    currentStage: currentOf(stages),
    stages,
  };
}

/**
 * One vendor's own journey on a project shared with it — so a vendor learns nothing about who
 * else the customer asked or bought from.
 */
export const deriveVendorSourcingTimeline = (
  projectId: string,
  vendorOrgId: string,
  facts: SourcingTimelineFacts,
): VendorSourcingTimeline => ({ projectId, ...sellerJourney(facts, vendorOrgId) });
