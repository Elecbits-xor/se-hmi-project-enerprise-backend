import type { OfferReason } from '../../../shared/constants/constants.js';

/**
 * Small normalization helpers shared by provider mappers. Distributor payloads
 * disagree on formats (numeric vs "₹655.06", "210 Days" vs bare weeks), so these
 * turn provider-native values into the plain numbers the schema stores.
 */

/** Map a non-2xx HTTP status to a transient offer reason (all are retryable). */
export const classifyHttpError = (status: number): OfferReason => {
  if (status === 401 || status === 403) return 'auth_error';
  if (status === 429) return 'rate_limited';
  return 'server_error'; // 5xx and any other unexpected non-2xx
};

/** Strip currency symbols / commas from a price ("₹655.06", "$1,234.5") -> number. */
export const parsePrice = (
  raw: string | number | null | undefined,
): number | undefined => {
  if (raw == null) return undefined;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : undefined;
  const cleaned = raw.replace(/[^0-9.]/g, '');
  if (cleaned === '') return undefined;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : undefined;
};

/** Parse a possibly-stringy integer (Mouser "0", "1500") -> number | undefined. */
export const parseIntSafe = (
  raw: string | number | null | undefined,
): number | undefined => {
  if (raw == null) return undefined;
  if (typeof raw === 'number') return Number.isInteger(raw) ? raw : undefined;
  const cleaned = raw.replace(/[^0-9-]/g, '');
  if (cleaned === '' || cleaned === '-') return undefined;
  const n = Number(cleaned);
  return Number.isInteger(n) ? n : undefined;
};

/** Parse lead-time text ("210 Days", "6 Weeks") -> days. */
export const leadTextToDays = (raw: string | null | undefined): number | undefined => {
  if (!raw) return undefined;
  const m = raw.match(/(\d+)\s*(day|week)/i);
  if (!m) return undefined;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return undefined;
  return /week/i.test(m[2]) ? n * 7 : n;
};

/** DigiKey reports manufacturer lead as a bare number of WEEKS ("30"). */
export const weeksToDays = (weeks: string | null | undefined): number | undefined => {
  if (!weeks) return undefined;
  const n = Number(weeks);
  return Number.isFinite(n) ? n * 7 : undefined;
};
