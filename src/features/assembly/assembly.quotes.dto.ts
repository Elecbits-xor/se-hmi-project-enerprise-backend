import type {
  AssemblyCostLine,
  AssemblyQuoteOfferRow,
  AssemblyQuoteOrgSelectionRow,
} from '../../db/schema/index.js';
import { multiplyMoney } from '../../shared/helpers/money.js';
import type {
  AssemblyQuoteOfferWithMemberRow,
  CustomerForwardedOfferRow,
} from './assembly.quotes.repository.js';
import type {
  AssemblyQuoteOffer,
  AssemblyQuoteOfferWithMember,
  AssemblyQuoteOrgSelection,
  CustomerAssemblyCostLine,
  CustomerForwardedQuote,
} from './assembly.quotes.schema.js';

/**
 * Pure row -> response mapper for assembly-quote offers. The return type is the `z.infer<>`
 * DTO, so a schema change fails to compile here until the mapper is updated. `costBreakdown` is
 * stored jsonb, typed as `AssemblyCostLine[]` on the column, so it needs no cast — and a mapper
 * that reaches for a field the shape does not have now fails to compile rather than handing a
 * client `undefined`.
 */
export const toAssemblyQuoteOffer = (o: AssemblyQuoteOfferRow): AssemblyQuoteOffer => ({
  id: o.id,
  assemblyQuoteId: o.assemblyQuoteId,
  projectId: o.projectId,
  source: o.source,
  quotedByOrgId: o.quotedByOrgId,
  quotedByMembershipId: o.quotedByMembershipId,
  currency: o.currency,
  boardsCount: o.boardsCount,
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

/** An offer as the LIST returns it — same as `toAssemblyQuoteOffer` but the author's membership
 *  is nested as `{ id, name }` (null when the member is gone). */
export const toAssemblyQuoteOfferWithMember = (
  o: AssemblyQuoteOfferWithMemberRow,
): AssemblyQuoteOfferWithMember => ({
  id: o.id,
  assemblyQuoteId: o.assemblyQuoteId,
  projectId: o.projectId,
  source: o.source,
  quotedByOrg: { id: o.quotedByOrgId, name: o.orgName },
  quotedByMembership: o.quotedByMembershipId
    ? { id: o.quotedByMembershipId, name: o.memberName }
    : null,
  /* Who the price actually came from on a MIRROR, which `source` cannot say: it records how the
   * price was obtained, so every offline supplier's mirror reads `offline_vendor`. Null on
   * anything elecbits priced itself, which is every offer outside its own copies. */
  sourcedFromOrg:
    o.sourcedFromOrgId && o.sourcedFromOrgName
      ? { id: o.sourcedFromOrgId, name: o.sourcedFromOrgName }
      : null,
  currency: o.currency,
  boardsCount: o.boardsCount,
  costBreakdown: o.costBreakdown,
  subtotalAmount: Number(o.subtotalAmount),
  taxRateBps: o.taxRateBps,
  taxAmount: Number(o.taxAmount),
  totalAmount: Number(o.totalAmount),
  note: o.note,
  createdAt: o.createdAt.toISOString(),
  updatedAt: o.updatedAt.toISOString(),
});

/**
 * One cost line as the buyer sees it.
 *
 * `quotedAmount` is `quantity × quotedUnitPrice`, recomputed here rather than stored, because
 * the markup was applied to the unit on save — so the multiplication is exact and the customer's
 * arithmetic reconciles with ours. Note what is NOT copied across: `sourcedUnitCost`,
 * `landedUnitCost`, `marginBps`.
 */
const toCustomerAssemblyCostLine = (l: AssemblyCostLine): CustomerAssemblyCostLine => ({
  uom: l.uom,
  packaging: l.packaging,
  label: l.label,
  quantity: l.quantity,
  quotedUnitPrice: l.quotedUnitPrice,
  quotedAmount: multiplyMoney(l.quotedUnitPrice, l.quantity),
  ...(l.taxCode === undefined ? {} : { taxCode: l.taxCode }),
  amortization: l.amortization,
  ...(l.description === undefined ? {} : { description: l.description }),
});

/**
 * A forwarded quote as the customer sees it — the quoting org + offer pricing, keyed by the
 * tier-2 `selectionId` (the accept target). The vendor's internal author is not exposed.
 *
 * Every cost line is mapped through its own customer type rather than echoed from the row.
 * Echoing it is what sent the vendor's buy price and its markup to the buyer (note 62 §4).
 */
export const toCustomerForwardedQuote = (
  r: CustomerForwardedOfferRow,
): CustomerForwardedQuote => ({
  selectionId: r.selectionId,
  quotedByOrg: { id: r.quotingOrgId, name: r.quotingOrgName },
  id: r.id,
  projectId: r.projectId,
  currency: r.currency,
  boardsCount: r.boardsCount,
  costBreakdown: r.costBreakdown.map(toCustomerAssemblyCostLine),
  subtotalAmount: Number(r.subtotalAmount),
  taxRateBps: r.taxRateBps,
  taxAmount: Number(r.taxAmount),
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
