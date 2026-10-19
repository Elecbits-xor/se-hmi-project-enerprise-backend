import createError from 'http-errors';
import { env } from '../../../config/env.js';
import { logger } from '../../../config/logger.js';
import type { OfferReason } from '../../../shared/constants/constants.js';
import { absoluteUrl, normalizeMpn } from '../../../shared/helpers/helpers.js';
import { classifyHttpError, weeksToDays } from './parse.js';
import { createRateLimiter } from './rateLimiter.js';
import type {
  NormalizedComponent,
  NormalizedVariation,
  Provider,
  ProviderResult,
} from './types.js';

// DigiKey allows ~120 requests/min. Both the token call and product lookups go
// through this one bucket (they share the same quota).
const limiter = createRateLimiter({ perMinute: 120 });

// Abort a stalled request so it can't hang the worker; on abort we return `timeout`.
const FETCH_TIMEOUT_MS = 30_000;

// Only the fields we read are typed; the whole Product object is kept in `raw`.
interface DkPricing {
  BreakQuantity?: number;
  UnitPrice?: number;
  TotalPrice?: number;
}

interface DkVariation {
  DigiKeyProductNumber?: string;
  PackageType?: { Name?: string };
  StandardPricing?: DkPricing[];
  QuantityAvailableforPackageType?: number;
  MinimumOrderQuantity?: number;
}

interface DkParameter {
  ParameterText?: string;
  ValueText?: string;
}

// DigiKey nests the part's category from the top level down: one child per level, to the leaf.
interface DkCategory {
  CategoryId?: number;
  Name?: string;
  ChildCategories?: DkCategory[];
}

interface DkProduct {
  Description?: { ProductDescription?: string; DetailedDescription?: string };
  Manufacturer?: { Name?: string };
  ManufacturerProductNumber?: string;
  UnitPrice?: number;
  ProductUrl?: string;
  DatasheetUrl?: string;
  PhotoUrl?: string;
  ProductVariations?: DkVariation[];
  QuantityAvailable?: number;
  ProductStatus?: { Status?: string };
  Parameters?: DkParameter[];
  Category?: DkCategory;
  ManufacturerLeadWeeks?: string;
  Series?: { Name?: string };
  Classifications?: {
    ReachStatus?: string;
    RohsStatus?: string;
    // '1  (Unlimited)', '3  (168 Hours)', '5A  (24 Hours)', 'Not Applicable' — the level and its
    // floor life in one string. Only the level is kept; the floor life lives on the level's row.
    MoistureSensitivityLevel?: string;
    ExportControlClassNumber?: string;
    HtsusCode?: string;
  };
}

interface DkResponse {
  SearchLocaleUsed?: { Currency?: string };
  Product?: DkProduct;
}

interface DkTokenResponse {
  access_token?: string;
  expires_in?: number;
}

/**
 * DigiKey uses OAuth2 client-credentials: exchange id+secret for a short-lived
 * bearer token. Cache it in-process and refresh a minute before expiry so we
 * don't round-trip the token endpoint on every part lookup.
 */
let tokenCache: { token: string; expiresAt: number } | undefined;
// Single-flight guard: the in-progress token refresh, if any. Concurrent lines
// await this same promise instead of each firing their own token request.
let inFlightToken: Promise<string> | undefined;

/** Actually exchange credentials for a token and cache it. */
const fetchToken = async (): Promise<string> => {
  const { clientId, clientSecret, baseUrl } = env.digikey;
  if (!clientId || !clientSecret) {
    logger.error('DigiKey credentials not configured');
    throw createError(500, 'DigiKey credentials not configured', {
      reason: 'token_error',
    });
  }
  await limiter.acquire(); // the token endpoint counts against DigiKey's quota too
  const res = await fetch(`${baseUrl}/v1/oauth2/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'client_credentials',
    }),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    logger.error(`DigiKey auth failed (${res.status})`);
    // Bad credentials -> auth_error; anything else on the token endpoint -> token_error.
    throw createError(502, `DigiKey auth failed (${res.status})`, {
      reason: res.status === 401 || res.status === 403 ? 'auth_error' : 'token_error',
    });
  }
  const data = (await res.json()) as DkTokenResponse;
  if (!data.access_token) {
    logger.error('DigiKey auth returned no token');
    throw createError(502, 'DigiKey auth returned no token', {
      reason: 'token_error',
    });
  }
  tokenCache = {
    token: data.access_token,
    expiresAt: Date.now() + (data.expires_in ?? 599) * 1000,
  };
  return tokenCache.token;
};

const getToken = async (): Promise<string> => {
  // Fresh cached token -> no refresh needed.
  if (tokenCache && tokenCache.expiresAt > Date.now() + 60_000) {
    return tokenCache.token;
  }
  // Single-flight: if a refresh is already running, await it rather than firing a
  // second token request. `finally` clears the guard so a failed refresh retries.
  if (!inFlightToken) {
    inFlightToken = fetchToken().finally(() => {
      inFlightToken = undefined;
    });
  }
  return inFlightToken;
};

/**
 * The part's category path, top level first, down to the leaf. Follows the first child at each
 * level: a product sits in exactly one leaf, so each level carries one child. Undefined when
 * DigiKey sent no usable category.
 */
const digikeyCategoryPath = (
  category: DkCategory | undefined,
): NormalizedComponent['distributorCategory'] => {
  const path: Array<{ externalId: string; name: string }> = [];
  for (let node = category; node; node = node.ChildCategories?.[0]) {
    if (node.CategoryId === undefined || !node.Name) break;
    path.push({ externalId: String(node.CategoryId), name: node.Name });
  }
  return path.length ? { source: 'digikey', path } : undefined;
};

const mapComponent = (product: DkProduct): NormalizedComponent => ({
  mpn: product.ManufacturerProductNumber ?? '',
  manufacturer: product.Manufacturer?.Name ?? '',
  description: product.Description?.ProductDescription || undefined,
  detailedDescription: product.Description?.DetailedDescription || undefined,
  category: product.Category?.Name || undefined,
  distributorCategory: digikeyCategoryPath(product.Category),
  lifecycleStatus: product.ProductStatus?.Status || undefined,
  datasheetUrl: absoluteUrl(product.DatasheetUrl || undefined),
  imageUrl: absoluteUrl(product.PhotoUrl || undefined),
  productUrl: absoluteUrl(product.ProductUrl || undefined),
  rohsStatus: product.Classifications?.RohsStatus || undefined,
  reachStatus: product.Classifications?.ReachStatus || undefined,
  mslRaw: product.Classifications?.MoistureSensitivityLevel || undefined,
  eccn: product.Classifications?.ExportControlClassNumber || undefined,
  htsusCode: product.Classifications?.HtsusCode || undefined,
});

// Every packaging option becomes a NormalizedVariation — the per-line selector
// picks the one that fits the line's quantity (§ docs/10). We no longer pre-select
// `[0]`, which could be a high-MOQ tray a small line can't buy.
const mapVariations = (product: DkProduct): NormalizedVariation[] =>
  (product.ProductVariations ?? []).map((v) => ({
    supplierPartNumber: v.DigiKeyProductNumber || undefined,
    packaging: v.PackageType?.Name || undefined,
    moq: v.MinimumOrderQuantity ?? 1,
    stock: v.QuantityAvailableforPackageType ?? 0,
    priceBreaks: (v.StandardPricing ?? [])
      .map((p) => ({
        qty: p.BreakQuantity ?? 0,
        unitPrice: p.UnitPrice ?? 0,
        totalPrice: p.TotalPrice,
      }))
      .filter((b) => b.unitPrice > 0),
  }));

/** The DigiKey distributor integration. */
export const createDigikeyProvider = (): Provider => ({
  source: 'digikey',
  isConfigured: () => Boolean(env.digikey.clientId && env.digikey.clientSecret),
  fetch: async (mpn): Promise<ProviderResult> => {
    const { baseUrl, clientId, clientSecret } = env.digikey;
    if (!clientId || !clientSecret) {
      logger.error('DigiKey credentials not configured');
      return { reason: 'token_error' };
    }

    try {
      const token = await getToken();
      const normalizedMpn = normalizeMpn(mpn);
      const url = `${baseUrl}/products/v4/search/${encodeURIComponent(normalizedMpn)}/productdetails`;

      logger.debug({ mpn, source: 'digikey' }, 'fetching part from distributor');

      await limiter.acquire(); // wait for a rate-limit token before calling DigiKey
      const res = await fetch(url, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: {
          Authorization: `Bearer ${token}`,
          'X-DIGIKEY-Client-Id': clientId,
          // 'X-DIGIKEY-Locale-Site': 'IN',
          'X-DIGIKEY-Locale-Language': 'en',
          'X-DIGIKEY-Locale-Currency': 'USD',
          accept: 'application/json',
        },
      });

      if (res.status === 404) return { reason: 'not_found' };
      if (!res.ok) return { reason: classifyHttpError(res.status) };

      const data = (await res.json()) as DkResponse;
      const product = data.Product;
      if (!product?.ManufacturerProductNumber) return { reason: 'not_found' };

      // Found: return the component + every variation. Stock/MOQ/pricing are
      // quantity-relative, so out_of_stock / no_price are decided per line by the
      // selector, not here.
      return {
        reason: null,
        component: mapComponent(product),
        variations: mapVariations(product),
        currency: data.SearchLocaleUsed?.Currency || undefined,
        leadTimeDays: weeksToDays(product.ManufacturerLeadWeeks),
        stock: product.QuantityAvailable, // product-level total; disambiguates no_price
        raw: product,
      };
    } catch (err) {
      // getToken throws with a `reason`; a raw network/abort error means we never
      // got a response -> timeout.
      const reason = (err as { reason?: OfferReason }).reason ?? 'timeout';
      logger.warn({ mpn, source: 'digikey', err }, 'digikey fetch failed');
      return { reason };
    }
  },
});
