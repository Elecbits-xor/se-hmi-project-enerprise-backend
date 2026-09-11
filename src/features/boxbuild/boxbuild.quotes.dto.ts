import type { BoxBuildQuoteLineRow } from '../../db/schema/index.js';
import {
  BOX_BUILD_LINE_KINDS,
  type BoxBuildLineKind,
} from '../../shared/constants/constants.js';
import type {
  BoxBuildCustomerQuoteRow,
  BoxBuildQuoteOfferWithMemberRow,
} from './boxbuild.quotes.repository.js';
import type {
  BoxBuildCustomerQuote,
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
 *  missing and what forwarding refuses on, so the two can never disagree. */
export const missingLineKinds = (
  savedKinds: Iterable<BoxBuildLineKind>,
): BoxBuildLineKind[] => {
  const saved = new Set(savedKinds);
  return BOX_BUILD_LINE_KINDS.filter((kind) => !saved.has(kind));
};

export const toBoxBuildQuoteLine = (l: BoxBuildQuoteLineRow): BoxBuildQuoteLine => ({
  id: l.id,
  lineKind: l.lineKind,
  costAmount: l.costAmount,
  marginBps: l.marginBps,
  marginAmount: l.marginAmount,
  totalAmount: l.totalAmount,
  taxCode: l.taxCode,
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
  missingLineKinds: missingLineKinds(lines.map((line) => line.lineKind)),
  createdAt: o.createdAt.toISOString(),
  updatedAt: o.updatedAt.toISOString(),
});

/** A forwarded offer for the customer's compare list: the quoting org and the whole sheet, with
 *  the selection that forwards it, and none of the vendor's internal ids. */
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
  lines: toSheetLines(lines),
  createdAt: o.createdAt.toISOString(),
  updatedAt: o.updatedAt.toISOString(),
});
