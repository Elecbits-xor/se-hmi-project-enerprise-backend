import type { BoxBuildQuoteLineRow, QuoteCostLine } from '../../db/schema/index.js';
import { multiplyMoney } from '../../shared/helpers/money.js';
import {
  BOX_BUILD_LINE_KINDS,
  type BoxBuildLineKind,
} from '../../shared/constants/constants.js';
import type {
  BoxBuildCustomerQuoteRow,
  BoxBuildQuoteOfferWithMemberRow,
} from './boxbuild.quotes.repository.js';
import type {
  BoxBuildCustomerCostLine,
  BoxBuildCustomerQuote,
  BoxBuildCustomerQuoteLine,
  BoxBuildQuoteLine,
  BoxBuildQuoteOffer,
} from './boxbuild.quotes.schema.js';

/**
 * Pure row -> response mappers for box build quotes. The return types are the `z.infer<>` DTOs,
 * so a schema change fails to compile here until the mapper follows.
 *
 * Money columns are numeric and arrive from the driver as decimal strings. They are passed
 * through as strings — never `Number()`'d — so a rupee amount stays exact on the wire.
 */

// Sheet order is the order BOX_BUILD_LINE_KINDS declares. Sorted here rather than in SQL so the
// canonical order stays that one tuple instead of a second copy in a CASE expression.
const SHEET_ORDER = new Map(
  BOX_BUILD_LINE_KINDS.map((kind, index) => [kind, index] as const),
);

/** The categories not saved yet, in sheet order. One definition for what the offer shows as
 *  missing and what forwarding refuses on, so the two can never disagree. `requiredKinds` is
 *  the project's scope — all eight, or a sourcing project's opened stages. */
export const missingLineKinds = (
  savedKinds: Iterable<BoxBuildLineKind>,
  requiredKinds: readonly BoxBuildLineKind[] = BOX_BUILD_LINE_KINDS,
): BoxBuildLineKind[] => {
  const saved = new Set(savedKinds);
  const required = new Set(requiredKinds);
  return BOX_BUILD_LINE_KINDS.filter((kind) => required.has(kind) && !saved.has(kind));
};

export const toBoxBuildQuoteLine = (l: BoxBuildQuoteLineRow): BoxBuildQuoteLine => ({
  id: l.id,
  lineKind: l.lineKind,
  totalSourcedCost: l.totalSourcedCost,
  totalLandedCost: l.totalLandedCost,
  totalMargin: l.totalMargin,
  totalQuotedAmount: l.totalQuotedAmount,
  costBreakdown: l.costBreakdown,
  note: l.note,
  createdAt: l.createdAt.toISOString(),
  updatedAt: l.updatedAt.toISOString(),
});

/** Saved lines as the sheet shows them, in BOX_BUILD_LINE_KINDS order. */
const toSheetLines = (lines: BoxBuildQuoteLineRow[]): BoxBuildQuoteLine[] =>
  [...lines]
    .sort(
      (a, b) => (SHEET_ORDER.get(a.lineKind) ?? 0) - (SHEET_ORDER.get(b.lineKind) ?? 0),
    )
    .map(toBoxBuildQuoteLine);

/** An offer with its saved lines in sheet order, and the categories it still has to price. */
export const toBoxBuildQuoteOffer = (
  o: BoxBuildQuoteOfferWithMemberRow,
  lines: BoxBuildQuoteLineRow[],
  requiredKinds?: readonly BoxBuildLineKind[],
): BoxBuildQuoteOffer => ({
  id: o.id,
  boxbuildQuoteId: o.boxbuildQuoteId,
  projectId: o.projectId,
  quotedByOrg: { id: o.quotedByOrgId, name: o.orgName },
  quotedByMembership: o.quotedByMembershipId
    ? { id: o.quotedByMembershipId, name: o.memberName }
    : null,
  currency: o.currency,
  totalUnits: o.totalUnits,
  boardsCount: o.boardsCount,
  subtotalAmount: o.subtotalAmount,
  taxRateBps: o.taxRateBps,
  taxAmount: o.taxAmount,
  totalAmount: o.totalAmount,
  note: o.note,
  lines: toSheetLines(lines),
  missingLineKinds: missingLineKinds(
    lines.map((line) => line.lineKind),
    requiredKinds,
  ),
  createdAt: o.createdAt.toISOString(),
  updatedAt: o.updatedAt.toISOString(),
});

/**
 * One sub-line as the buyer sees it.
 *
 * `quotedAmount` is `quantity × quotedUnitPrice`, recomputed here rather than stored, because
 * the markup was applied to the unit on save — so the multiplication is exact and the customer's
 * arithmetic reconciles with ours. Note what is NOT copied across: `sourcedUnitCost`,
 * `landedUnitCost`, `marginBps`.
 */
const toBoxBuildCustomerCostLine = (l: QuoteCostLine): BoxBuildCustomerCostLine => ({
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

/** One category as the buyer sees it: the price, and the working in quoted money. */
const toBoxBuildCustomerQuoteLine = (
  l: BoxBuildQuoteLineRow,
): BoxBuildCustomerQuoteLine => ({
  id: l.id,
  lineKind: l.lineKind,
  quotedAmount: l.totalQuotedAmount,
  breakdown: l.costBreakdown?.map(toBoxBuildCustomerCostLine) ?? null,
  note: l.note,
  createdAt: l.createdAt.toISOString(),
  updatedAt: l.updatedAt.toISOString(),
});

/** The customer's sheet lines, in the vendor sheet's own order. */
const toCustomerSheetLines = (
  lines: BoxBuildQuoteLineRow[],
): BoxBuildCustomerQuoteLine[] =>
  [...lines]
    .sort(
      (a, b) => (SHEET_ORDER.get(a.lineKind) ?? 0) - (SHEET_ORDER.get(b.lineKind) ?? 0),
    )
    .map(toBoxBuildCustomerQuoteLine);

/**
 * A forwarded offer for the customer's compare list.
 *
 * Maps through its own line type rather than reusing `toSheetLines`: sharing the vendor mapper
 * is what put the seller's cost and markup in front of the buyer in the first place.
 */
export const toBoxBuildCustomerQuote = (
  o: BoxBuildCustomerQuoteRow,
  lines: BoxBuildQuoteLineRow[],
): BoxBuildCustomerQuote => ({
  id: o.id,
  selectionId: o.selectionId,
  projectId: o.projectId,
  quotedByOrg: { id: o.quotedByOrgId, name: o.orgName },
  currency: o.currency,
  totalUnits: o.totalUnits,
  boardsCount: o.boardsCount,
  subtotalAmount: o.subtotalAmount,
  taxRateBps: o.taxRateBps,
  taxAmount: o.taxAmount,
  totalAmount: o.totalAmount,
  note: o.note,
  lines: toCustomerSheetLines(lines),
  createdAt: o.createdAt.toISOString(),
  updatedAt: o.updatedAt.toISOString(),
});
