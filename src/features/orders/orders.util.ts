import type { AddressSnapshot } from './orders.schema.js';

/**
 * Small helpers for the goods plane.
 *
 * `financialYear` is duplicated from `payments/payment.util.ts` rather than imported. It is five
 * lines of date arithmetic, and importing it would make the goods plane depend on the money
 * plane's util module for the first time — a dependency that buys nothing and would have to be
 * unpicked the moment either side moves. The two must agree on the series format (`2026-27`), and
 * that agreement is what the comment on each is for.
 */

/** India financial year for a date, e.g. Aug 2026 -> "2026-27" (FY starts in April). */
export const financialYear = (d: Date): string => {
  const y = d.getUTCFullYear();
  const start = d.getUTCMonth() >= 3 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
};

/**
 * Convert an inbound address into the shape actually stored in `ship_to_snapshot` /
 * `ship_from_snapshot` — the frozen `addresses` ROW, whose keys are column names.
 *
 * The API speaks `name` / `company` / `pincode` / `phone`; the column holds `contactName` /
 * `companyName` / `postalCode` / `contactPhone`, because PO/PI freezes the row verbatim and the
 * order's own snapshot arrived that way. Writing the API shape straight into the column would
 * leave two shapes in one jsonb field, and `toAddressSnapshot` would read the newer rows as all
 * nulls — a silent, shape-dependent data loss.
 *
 * This is the exact inverse of `toAddressSnapshot`, and the pair is why the column stays
 * single-shaped whichever side wrote it.
 */
export const toStoredAddress = (
  address: Partial<AddressSnapshot> | null | undefined,
): Record<string, string | null> | null => {
  if (!address) return null;
  // `Partial`, because the INBOUND shape is optional per field while the stored row is not: a
  // caller sends the fields it has. Every key is still written — as null when absent — so the
  // column holds one shape whether the order froze it or a vendor supplied it.
  return {
    contactName: address.name ?? null,
    companyName: address.company ?? null,
    line1: address.line1 ?? null,
    line2: address.line2 ?? null,
    city: address.city ?? null,
    state: address.state ?? null,
    stateCode: address.stateCode ?? null,
    postalCode: address.pincode ?? null,
    country: address.country ?? null,
    contactPhone: address.phone ?? null,
  };
};

/**
 * A stored address snapshot passed through unchanged, when one already exists.
 *
 * Used to default a consignment's `ship_to` from `orders.shipping_snapshot`: the order froze an
 * `addresses` row at checkout, and copying it VERBATIM is what keeps the consignment's snapshot
 * the same shape as the order's. Round-tripping it through `toAddressSnapshot` + `toStoredAddress`
 * would silently drop any key those two do not name.
 *
 * Returns null for anything that is not a plain object, so a malformed snapshot becomes "no
 * address" — which the caller turns into a clear 400 rather than a not-null violation at insert.
 */
export const asStoredAddress = (raw: unknown): Record<string, unknown> | null =>
  raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
