import type {
  QuotableLineRow,
  VendorOfferRow,
} from './component-sourcing.vendor-quotes.repository.js';
import type {
  CsQuotableLine,
  CsQuoteOffer,
} from './component-sourcing.vendor-quotes.schema.js';

/**
 * Row -> response mappers for vendor-side CS quotes. Pure: no repository, no logger, no await.
 * Because each return type is the `z.infer<>` of the documented schema, a schema change fails to
 * compile here until the mapper is updated — the response cannot quietly drift from the docs.
 */

/**
 * What the line actually costs at this offer. Derived rather than stored, and returned so the
 * frontend does not recompute it a different way: this is the figure the auto-forward ranked on
 * (docs/23 §3), so a second definition of it would make the grid disagree with the pick.
 *
 * Null when the offer carries no price — an out-of-stock or not-found row has nothing to total.
 */
const lineTotal = (row: VendorOfferRow): string | null => {
  if (row.unitPrice === null) return null;
  return (Number(row.unitPrice) * (row.adjustedQty ?? row.quantity)).toFixed(2);
};

/** `forwardedOfferId` is the line's, not the offer's — `isForwarded` is the comparison, which is
 *  why nothing on the offer row records it and it cannot go stale. */
export const toCsQuoteOffer = (
  row: VendorOfferRow,
  forwardedOfferId: string | null,
): CsQuoteOffer => ({
  id: row.id,
  lineId: row.lineId,
  source: row.source,
  quotedByMembership: row.quotedByMembershipId
    ? { id: row.quotedByMembershipId, name: row.memberName }
    : null,
  currency: row.currency,
  unitPrice: row.unitPrice,
  quantity: row.quantity,
  adjustedQty: row.adjustedQty,
  lineTotal: lineTotal(row),
  moq: row.moq,
  stock: row.stock,
  leadTimeDays: row.leadTimeDays,
  packaging: row.packaging,
  reason: row.reason,
  isForwarded: forwardedOfferId !== null && row.id === forwardedOfferId,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

/**
 * The order quantity a vendor prices against: the BOM's per-board quantity times the project's
 * board count. `boardsCount` is null only for a line whose project is gone, where 1 is the
 * honest fallback — the same treatment the enrichment worker gives it.
 */
export const orderQuantityOf = (row: {
  quantity: number;
  boardsCount: number | null;
}): number => row.quantity * (row.boardsCount ?? 1);

export const toCsQuotableLine = (
  row: QuotableLineRow,
  offers: CsQuoteOffer[],
): CsQuotableLine => ({
  lineId: row.lineId,
  position: row.position,
  mpn: row.mpn,
  manufacturer: row.manufacturer,
  description: row.description,
  designatorHint: row.designatorHint,
  quantity: row.quantity,
  orderQuantity: orderQuantityOf(row),
  enrichmentStatus: row.enrichmentStatus,
  forwardedOfferId: row.forwardedOfferId,
  // Accepted only when the customer's pick IS this org's selection. Another vendor winning the
  // line leaves ours editable — it simply did not win.
  isAccepted:
    row.acceptedOrgSelectionId !== null && row.acceptedOrgSelectionId === row.selectionId,
  myOffers: offers,
});
