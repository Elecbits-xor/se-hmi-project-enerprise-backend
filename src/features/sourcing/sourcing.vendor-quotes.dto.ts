import type {
  QuotableLineRow,
  VendorOfferRow,
} from './sourcing.vendor-quotes.repository.js';
import type {
  SourcingQuotableLine,
  SourcingQuoteOffer,
} from './sourcing.vendor-quotes.schema.js';
// Shared, not restated: the customer's requested unit reads the same on either side.
import {
  catalogueMslOf,
  requestedPackagingOf,
  requestedUomOf,
  toComponent,
} from './sourcing.dto.js';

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
  // Off the QUOTED unit, not the sourced cost. The comment above is the reason: this has to be
  // the figure the auto-forward ranked on, and `pickBestOffer` ranks on what the customer pays.
  // Totalling the cost instead would put a different number beside the pick it is meant to
  // explain, on every line where the margin is not zero.
  if (row.quotedUnitPrice === null) return null;
  return (Number(row.quotedUnitPrice) * (row.adjustedQty ?? row.quantity)).toFixed(2);
};

/** `forwardedOfferId` is the line's, not the offer's — `isForwarded` is the comparison, which is
 *  why nothing on the offer row records it and it cannot go stale. */
export const toSourcingQuoteOffer = (
  row: VendorOfferRow,
  forwardedOfferId: string | null,
): SourcingQuoteOffer => ({
  id: row.id,
  lineId: row.lineId,
  source: row.source,
  sourcedFromOrg:
    row.sourcedFromOrgId && row.sourcedFromOrgName
      ? { id: row.sourcedFromOrgId, name: row.sourcedFromOrgName }
      : null,
  quotedByMembership: row.quotedByMembershipId
    ? { id: row.quotedByMembershipId, name: row.memberName }
    : null,
  currency: row.currency,
  sourcedUnitCost: row.sourcedUnitCost,
  freight: row.freight,
  insurance: row.insurance,
  inland: row.inland,
  basicCustomsDutyPct: row.basicCustomsDutyPct,
  swsPercent: row.swsPercent,
  igstPercent: row.igstPercent,
  taxRateBps: row.taxRateBps,
  marginBps: row.marginBps,
  landedUnitCost: row.landedUnitCost,
  quotedUnitPrice: row.quotedUnitPrice,
  quantity: row.quantity,
  adjustedQty: row.adjustedQty,
  lineTotal: lineTotal(row),
  moq: row.moq,
  stock: row.stock,
  leadTimeDays: row.leadTimeDays,
  uom: row.uom,
  packaging: row.packaging,
  supplierPackaging: row.supplierPackaging,
  msl: row.msl,
  taxCode: row.taxCode,
  description: row.description,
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

export const toSourcingQuotableLine = (
  row: QuotableLineRow,
  offers: SourcingQuoteOffer[],
  /*
   * What the part files under, derived from the DISTRIBUTOR's category on the catalogue entry —
   * the same value the customer's grid shows, because it is a fact about the part rather than
   * about either party. The buyer's own line-level choice is a different field and stays theirs.
   *
   * Null where the mapping is unavailable, which costs the line its component block rather than
   * its price: the schema requires a category on a component, so there is no half-answer.
   */
  materialCategory:
    | NonNullable<SourcingQuotableLine['component']>['materialCategory']
    | null,
): SourcingQuotableLine => ({
  lineId: row.lineId,
  position: row.position,
  mpn: row.mpn,
  itemName: row.itemName,
  uom: requestedUomOf(row),
  packaging: requestedPackagingOf(row),
  msl: catalogueMslOf(row),
  manufacturer: row.manufacturer,
  component:
    row.component && materialCategory
      ? toComponent(row.component, materialCategory)
      : null,
  description: row.description,
  designatorHint: row.designatorHint,
  quantity: row.quantity,
  boardsCount: row.boardsCount ?? 1,
  orderQuantity: orderQuantityOf(row),
  enrichmentStatus: row.enrichmentStatus,
  forwardedOfferId: row.forwardedOfferId,
  // Accepted only when the customer's pick IS this org's selection. Another vendor winning the
  // line leaves ours editable — it simply did not win.
  isAccepted:
    row.acceptedOrgSelectionId !== null && row.acceptedOrgSelectionId === row.selectionId,
  myOffers: offers,
});
