import { env } from '../../../config/env.js';
import { logger } from '../../../config/logger.js';
import { absoluteUrl, normalizeMpn } from '../../../shared/helpers/helpers.js';
import { classifyHttpError, leadTextToDays, parseIntSafe, parsePrice } from './parse.js';
import { createRateLimiter } from './rateLimiter.js';
import type {
  NormalizedComponent,
  NormalizedVariation,
  PriceBreak,
  Provider,
  ProviderResult,
} from './types.js';

/** Mouser Search API base — the host is stable, only the key varies. */
const MOUSER_BASE = 'https://api.mouser.com';

// Mouser's search API allows ~30 requests/min; we cap at 28 for a little headroom
// against their gateway throttling (which surfaces as 401/403 → auth_error). Every
// call goes through this.
const limiter = createRateLimiter({ perMinute: 28 });

// Abort a stalled request so it can't hang the worker (a hung line would sit in
// `fetching` until the sweep reclaims it); on abort we return `timeout`.
const FETCH_TIMEOUT_MS = 30_000;

// Only the fields we read are typed; the whole part object is kept in `raw`.
interface MouserPriceBreak {
  Quantity?: number;
  Price?: string;
  Currency?: string;
}
interface MouserKeyValue {
  AttributeName?: string;
  AttributeValue?: string;
  ComplianceName?: string;
  ComplianceValue?: string;
}
interface MouserPart {
  Description?: string;
  DataSheetUrl?: string;
  ImagePath?: string;
  Category?: string;
  LeadTime?: string;
  LifecycleStatus?: string | null;
  Manufacturer?: string;
  ManufacturerPartNumber?: string;
  Min?: string;
  MouserPartNumber?: string;
  ProductAttributes?: MouserKeyValue[];
  PriceBreaks?: MouserPriceBreak[];
  ProductDetailUrl?: string;
  ROHSStatus?: string;
  AvailabilityInStock?: string;
  ProductCompliance?: MouserKeyValue[];
}
interface MouserResponse {
  Errors?: unknown[];
  SearchResults?: { NumberOfResult?: number; Parts?: MouserPart[] };
}

const attribute = (part: MouserPart, name: string): string | undefined =>
  part.ProductAttributes?.find((a) => a.AttributeName === name)?.AttributeValue ||
  undefined;

const compliance = (part: MouserPart, name: string): string | undefined =>
  part.ProductCompliance?.find((c) => c.ComplianceName === name)?.ComplianceValue ||
  undefined;

const mapComponent = (part: MouserPart): NormalizedComponent => ({
  mpn: part.ManufacturerPartNumber ?? '',
  manufacturer: part.Manufacturer ?? '',
  description: part.Description || undefined,
  category: part.Category || undefined,
  // Mouser reports only the leaf name; it has no ids and no path.
  distributorCategory: part.Category
    ? { source: 'mouser', name: part.Category }
    : undefined,
  lifecycleStatus: part.LifecycleStatus || undefined,
  datasheetUrl: absoluteUrl(part.DataSheetUrl || undefined),
  imageUrl: absoluteUrl(part.ImagePath || undefined),
  productUrl: absoluteUrl(part.ProductDetailUrl || undefined),
  rohsStatus: part.ROHSStatus || undefined,
  // No `mslRaw`: Mouser's payload carries RoHS, REACH, lifecycle and trade compliance, and no
  // moisture field at all — not one response in the cache contains one. A part sourced only from
  // Mouser therefore has no level until somebody at the gate reads it off the label.

  eccn: compliance(part, 'ECCN'),
  htsusCode: compliance(part, 'USHTS'),
});

// Mouser returns a single packaging per part, so it maps to a one-element
// variations array — the selector then handles MOQ/stock/tier-at-qty uniformly
// across providers. (Full Mouser multi-variation support is a later step.)
const mapVariations = (part: MouserPart): NormalizedVariation[] => {
  // Mouser prices are strings with a currency symbol ("₹655.06"); parse to numeric.
  // Mouser gives no line total, so derive it (qty * unitPrice) to match DigiKey,
  // which returns TotalPrice directly.
  const breaks: PriceBreak[] = (part.PriceBreaks ?? [])
    .map((b) => ({ qty: b.Quantity ?? 0, unitPrice: parsePrice(b.Price) }))
    .filter((b): b is PriceBreak => b.unitPrice !== undefined)
    .map((b) => ({ ...b, totalPrice: b.qty * b.unitPrice }));

  return [
    {
      supplierPartNumber: part.MouserPartNumber || undefined,
      packaging: attribute(part, 'Packaging'),
      moq: parseIntSafe(part.Min) ?? 1,
      stock: parseIntSafe(part.AvailabilityInStock), // undefined = unknown, NOT zero
      priceBreaks: breaks,
    },
  ];
};

/** The Mouser distributor integration. */
export const createMouserProvider = (): Provider => ({
  source: 'mouser',
  isConfigured: () => Boolean(env.mouser.apiKey),
  fetch: async (mpn): Promise<ProviderResult> => {
    const apiKey = env.mouser.apiKey;
    if (!apiKey) {
      logger.error('Mouser API key not configured');
      return { reason: 'auth_error' };
    }

    try {
      const url = `${MOUSER_BASE}/api/v1/search/partnumber?apiKey=${encodeURIComponent(apiKey)}`;
      logger.debug({ mpn, source: 'mouser' }, 'fetching part from distributor');
      const normalizedMpn = normalizeMpn(mpn);

      await limiter.acquire(); // wait for a rate-limit token before calling Mouser
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          SearchByPartRequest: {
            mouserPartNumber: normalizedMpn,
            partSearchOptions: 'Exact',
          },
        }),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });

      if (!res.ok) return { reason: classifyHttpError(res.status) };

      const data = (await res.json()) as MouserResponse;
      // Mouser reports invalid-key / rate issues as 200 + Errors[]; treat as a
      // transient server_error (retry) rather than a false "not found".
      if (data.Errors && data.Errors.length > 0) {
        logger.warn(
          { mpn, source: 'mouser', errors: data.Errors },
          'mouser returned errors',
        );
        return { reason: 'server_error' };
      }

      const parts = data.SearchResults?.Parts ?? [];
      // Not found is a 200 with empty Parts. Prefer an exact MPN match otherwise.
      const part =
        parts.find((p) => p.ManufacturerPartNumber?.toLowerCase() === normalizedMpn) ??
        parts[0];

      if (!part) return { reason: 'not_found' };

      // Found: return component + the (single) variation; stock/price are decided
      // per line by the selector, so no out_of_stock decision here.
      return {
        reason: null,
        component: mapComponent(part),
        variations: mapVariations(part),
        currency: part.PriceBreaks?.[0]?.Currency || undefined,
        leadTimeDays: leadTextToDays(part.LeadTime),
        stock: parseIntSafe(part.AvailabilityInStock), // product-level; disambiguates no_price
        raw: part,
      };
    } catch (err) {
      logger.warn({ mpn, source: 'mouser', err }, 'mouser fetch failed');
      return { reason: 'timeout' };
    }
  },
});
