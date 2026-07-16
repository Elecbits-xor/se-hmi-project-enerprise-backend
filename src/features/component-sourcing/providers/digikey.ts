import createError from 'http-errors';
import { env } from '../../../config/env.js';
import { logger } from '../../../config/logger.js';
import type { OfferReason } from '../../../shared/constants/constants.js';
import { classifyHttpError, weeksToDays } from './parse.js';
import type {
  NormalizedComponent,
  NormalizedOffer,
  PriceBreak,
  Provider,
  ProviderResult,
} from './types.js';
import { normalizeMpn } from '../../../shared/helpers/helpers.js';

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
  Category?: { Name?: string };
  ManufacturerLeadWeeks?: string;
  Series?: { Name?: string };
  Classifications?: {
    ReachStatus?: string;
    RohsStatus?: string;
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

const getToken = async (): Promise<string> => {
  const { clientId, clientSecret, baseUrl } = env.digikey;
  if (!clientId || !clientSecret) {
    logger.error('DigiKey credentials not configured');
    throw createError(500, 'DigiKey credentials not configured', {
      reason: 'token_error',
    });
  }
  if (tokenCache && tokenCache.expiresAt > Date.now() + 60_000) {
    return tokenCache.token;
  }
  const res = await fetch(`${baseUrl}/v1/oauth2/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'client_credentials',
    }),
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

const mapComponent = (product: DkProduct): NormalizedComponent => ({
  mpn: product.ManufacturerProductNumber ?? '',
  manufacturer: product.Manufacturer?.Name ?? '',
  description: product.Description?.ProductDescription || undefined,
  detailedDescription: product.Description?.DetailedDescription || undefined,
  category: product.Category?.Name || undefined,
  lifecycleStatus: product.ProductStatus?.Status || undefined,
  datasheetUrl: product.DatasheetUrl || undefined,
  imageUrl: product.PhotoUrl || undefined,
  productUrl: product.ProductUrl || undefined,
  rohsStatus: product.Classifications?.RohsStatus || undefined,
  reachStatus: product.Classifications?.ReachStatus || undefined,
  eccn: product.Classifications?.ExportControlClassNumber || undefined,
  htsusCode: product.Classifications?.HtsusCode || undefined,
});

const mapOffer = (product: DkProduct, currency: string | undefined): NormalizedOffer => {
  // MVP shortcut: take the first variation as the offer; the other packagings
  // (Tray / Cut Tape / Tape & Reel, each with its own price + MOQ) stay in `raw`.
  // TODO: pick the variation deliberately (or store one offer per packaging) when
  // the best-price algorithm lands and needs to compare packagings at quote qty.
  const variation = product.ProductVariations?.[0];
  const breaks: PriceBreak[] = (variation?.StandardPricing ?? [])
    .map((p) => ({
      qty: p.BreakQuantity ?? 0,
      unitPrice: p.UnitPrice ?? 0,
      totalPrice: p.TotalPrice,
    }))
    .filter((b) => b.unitPrice > 0);
  return {
    source: 'digikey',
    supplierPartNumber: variation?.DigiKeyProductNumber || undefined,
    currency: currency || undefined,
    unitPrice: product.UnitPrice ?? breaks[0]?.unitPrice,
    priceBreaks: breaks.length ? breaks : undefined,
    stock: variation?.QuantityAvailableforPackageType || undefined,
    moq: variation?.MinimumOrderQuantity,
    leadTimeDays: weeksToDays(product.ManufacturerLeadWeeks),
    packaging: variation?.PackageType?.Name || undefined,
    raw: product,
  };
};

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

      const res = await fetch(url, {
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

      const component = mapComponent(product);
      const offer = mapOffer(product, data.SearchLocaleUsed?.Currency);
      // Carried but nothing available -> out_of_stock (still return the data).
      if ((offer.stock ?? 0) <= 0) {
        return { reason: 'out_of_stock', component, offer };
      }
      return { reason: null, component, offer };
    } catch (err) {
      // getToken throws with a `reason`; a raw network/abort error means we never
      // got a response -> timeout.
      const reason = (err as { reason?: OfferReason }).reason ?? 'timeout';
      logger.warn({ mpn, source: 'digikey', err }, 'digikey fetch failed');
      return { reason };
    }
  },
});
