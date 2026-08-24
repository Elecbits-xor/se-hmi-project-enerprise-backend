import type {
  AssemblyQuoteOfferRow,
  AssemblyQuoteOrgSelectionRow,
} from '../../db/schema/index.js';
import type {
  AssemblyQuoteOfferWithMemberRow,
  CustomerForwardedOfferRow,
} from './assembly.quotes.repository.js';
import type {
  AssemblyQuoteOffer,
  AssemblyQuoteOfferWithMember,
  AssemblyQuoteOrgSelection,
  CustomerForwardedQuote,
} from './assembly.quotes.schema.js';

/**
 * Pure row -> response mapper for assembly-quote offers. The return type is the `z.infer<>`
 * DTO, so a schema change fails to compile here until the mapper is updated. `costBreakdown`
 * is stored jsonb (typed `unknown`); it's echoed as the schema's line array.
 */
export const toAssemblyQuoteOffer = (o: AssemblyQuoteOfferRow): AssemblyQuoteOffer => ({
  id: o.id,
  assemblyQuoteId: o.assemblyQuoteId,
  projectId: o.projectId,
  quotedByOrgId: o.quotedByOrgId,
  quotedByMembershipId: o.quotedByMembershipId,
  currency: o.currency,
  boardsCount: o.boardsCount,
  costBreakdown: o.costBreakdown as AssemblyQuoteOffer['costBreakdown'],
  // numeric columns come back as strings — return rupees as numbers for the client.
  subtotalAmount: Number(o.subtotalAmount),
  totalAmount: Number(o.totalAmount),
  note: o.note,
  createdAt: o.createdAt.toISOString(),
  updatedAt: o.updatedAt.toISOString(),
});

/** An offer as the LIST returns it — same as `toAssemblyQuoteOffer` but the author's membership
 *  is nested as `{ id, name }` (null when the member is gone). */
export const toAssemblyQuoteOfferWithMember = (
  o: AssemblyQuoteOfferWithMemberRow,
): AssemblyQuoteOfferWithMember => ({
  id: o.id,
  assemblyQuoteId: o.assemblyQuoteId,
  projectId: o.projectId,
  quotedByOrg: { id: o.quotedByOrgId, name: o.orgName },
  quotedByMembership: o.quotedByMembershipId
    ? { id: o.quotedByMembershipId, name: o.memberName }
    : null,
  currency: o.currency,
  boardsCount: o.boardsCount,
  costBreakdown: o.costBreakdown as AssemblyQuoteOfferWithMember['costBreakdown'],
  subtotalAmount: Number(o.subtotalAmount),
  totalAmount: Number(o.totalAmount),
  note: o.note,
  createdAt: o.createdAt.toISOString(),
  updatedAt: o.updatedAt.toISOString(),
});

/** A forwarded quote as the customer sees it — the quoting org + offer pricing, keyed by the
 *  tier-2 `selectionId` (the accept target). The vendor's internal author is not exposed. */
export const toCustomerForwardedQuote = (
  r: CustomerForwardedOfferRow,
): CustomerForwardedQuote => ({
  selectionId: r.selectionId,
  quotedByOrg: { id: r.quotingOrgId, name: r.quotingOrgName },
  id: r.id,
  projectId: r.projectId,
  currency: r.currency,
  boardsCount: r.boardsCount,
  costBreakdown: r.costBreakdown as CustomerForwardedQuote['costBreakdown'],
  subtotalAmount: Number(r.subtotalAmount),
  totalAmount: Number(r.totalAmount),
  note: r.note,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

/** A quoting org's forwarded pick (tier 2). */
export const toAssemblyQuoteOrgSelection = (
  s: AssemblyQuoteOrgSelectionRow,
): AssemblyQuoteOrgSelection => ({
  id: s.id,
  assemblyQuoteId: s.assemblyQuoteId,
  projectId: s.projectId,
  quotedByOrgId: s.quotedByOrgId,
  selectedOfferId: s.selectedOfferId,
  selectedByMembershipId: s.selectedByMembershipId,
  createdAt: s.createdAt.toISOString(),
  updatedAt: s.updatedAt.toISOString(),
});
