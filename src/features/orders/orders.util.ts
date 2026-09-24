import type { AddressSnapshot } from './orders.schema.js';

/**
 * Small helpers for the goods plane.
 *
 * `financialYear` used to live here, duplicated, so the goods plane would not have to depend on
 * the money plane's util module to stamp a shipment number. It now lives in
 * `shared/helpers/document-series.ts`, which answers that objection without three copies of the
 * same date arithmetic drifting apart.
 */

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
  address: Partial<AddressSnapshot>,
): Record<string, string | null> => {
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
