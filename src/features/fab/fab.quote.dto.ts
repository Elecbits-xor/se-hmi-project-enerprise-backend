import type {
  CustomerFabForwardedOfferRow,
  FabQuoteOfferRow,
  FabQuoteOfferWithMemberRow,
  FabQuoteOrgSelectionRow,
} from './fab.quote.repository.js';
import type {
  CustomerFabForwardedQuote,
  FabQuoteOffer,
  FabQuoteOfferWithMember,
  FabQuoteOrgSelection,
} from './fab.quotes.schema.js';

/**
 * Pure row -> response mapper for fab-quote offers (mirrors assembly's). The return type is the
 * `z.infer<>` DTO, so a schema change fails to compile here until the mapper is updated.
 * `costBreakdown` is stored jsonb, typed as `FabCostLine[]` on the column, so it needs no cast —
 * and a mapper reaching for a field the shape does not have now fails to compile rather than
 * handing a client `undefined`.
 */
export const toFabQuoteOffer = (o: FabQuoteOfferRow): FabQuoteOffer => ({
  id: o.id,
  fabQuoteId: o.fabQuoteId,
  projectId: o.projectId,
  source: o.source,
  quotedByOrgId: o.quotedByOrgId,
  quotedByMembershipId: o.quotedByMembershipId,
  currency: o.currency,
  costBreakdown: o.costBreakdown,
  // numeric columns come back as strings — return rupees as numbers for the client.
  subtotalAmount: Number(o.subtotalAmount),
  taxRateBps: o.taxRateBps,
  taxAmount: Number(o.taxAmount),
  totalAmount: Number(o.totalAmount),
  note: o.note,
  createdAt: o.createdAt.toISOString(),
  updatedAt: o.updatedAt.toISOString(),
});

/** A forwarded quote as the customer sees it — the quoting org + `source` + offer pricing, keyed
 *  by the tier-2 `selectionId` (the accept target). The vendor's internal author is not exposed. */
export const toCustomerFabForwardedQuote = (
  r: CustomerFabForwardedOfferRow,
): CustomerFabForwardedQuote => ({
  selectionId: r.selectionId,
  quotedByOrg: { id: r.quotingOrgId, name: r.quotingOrgName },
  id: r.id,
  projectId: r.projectId,
  source: r.source,
  currency: r.currency,
  costBreakdown: r.costBreakdown,
  subtotalAmount: Number(r.subtotalAmount),
  taxRateBps: r.taxRateBps,
  taxAmount: Number(r.taxAmount),
  totalAmount: Number(r.totalAmount),
  note: r.note,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

/** A quoting org's forwarded pick (tier 2). */
export const toFabQuoteOrgSelection = (
  s: FabQuoteOrgSelectionRow,
): FabQuoteOrgSelection => ({
  id: s.id,
  fabQuoteId: s.fabQuoteId,
  projectId: s.projectId,
  quotedByOrgId: s.quotedByOrgId,
  selectedOfferId: s.selectedOfferId,
  selectedByMembershipId: s.selectedByMembershipId,
  createdAt: s.createdAt.toISOString(),
  updatedAt: s.updatedAt.toISOString(),
});

/** An offer as the LIST returns it — same as `toFabQuoteOffer` but the author's membership is
 *  nested as `{ id, name }` (null when the member is gone). */
export const toFabQuoteOfferWithMember = (
  o: FabQuoteOfferWithMemberRow,
): FabQuoteOfferWithMember => ({
  id: o.id,
  fabQuoteId: o.fabQuoteId,
  projectId: o.projectId,
  source: o.source,
  quotedByOrg: { id: o.quotedByOrgId, name: o.orgName },
  quotedByMembership: o.quotedByMembershipId
    ? { id: o.quotedByMembershipId, name: o.memberName }
    : null,
  currency: o.currency,
  costBreakdown: o.costBreakdown,
  subtotalAmount: Number(o.subtotalAmount),
  taxRateBps: o.taxRateBps,
  taxAmount: Number(o.taxAmount),
  totalAmount: Number(o.totalAmount),
  note: o.note,
  createdAt: o.createdAt.toISOString(),
  updatedAt: o.updatedAt.toISOString(),
});
