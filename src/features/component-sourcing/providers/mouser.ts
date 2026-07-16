import { env } from '../../../config/env.js';
import { logger } from '../../../config/logger.js';
import { normalizeMpn } from '../../../shared/helpers/helpers.js';
import { classifyHttpError, leadTextToDays, parseIntSafe, parsePrice } from './parse.js';
import type {
  NormalizedComponent,
  NormalizedOffer,
  PriceBreak,
  Provider,
  ProviderResult,
} from './types.js';

/** Mouser Search API base — the host is stable, only the key varies. */
const MOUSER_BASE = 'https://api.mouser.com';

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
  lifecycleStatus: part.LifecycleStatus || undefined,
  datasheetUrl: part.DataSheetUrl || undefined,
  imageUrl: part.ImagePath || undefined,
  productUrl: part.ProductDetailUrl || undefined,
  rohsStatus: part.ROHSStatus || undefined,
  eccn: compliance(part, 'ECCN'),
  htsusCode: compliance(part, 'USHTS'),
});

const mapOffer = (part: MouserPart): NormalizedOffer => {
  // Mouser prices are strings with a currency symbol ("₹655.06"); parse to numeric.
  // Mouser gives no line total, so derive it (qty * unitPrice) to match DigiKey,
  // which returns TotalPrice directly.
  const breaks: PriceBreak[] = (part.PriceBreaks ?? [])
    .map((b) => ({ qty: b.Quantity ?? 0, unitPrice: parsePrice(b.Price) }))
    .filter((b): b is PriceBreak => b.unitPrice !== undefined)
    .map((b) => ({ ...b, totalPrice: b.qty * b.unitPrice }));

  return {
    source: 'mouser',
    supplierPartNumber: part.MouserPartNumber || undefined,
    currency: part.PriceBreaks?.[0]?.Currency || undefined,
    unitPrice: breaks[0]?.unitPrice,
    priceBreaks: breaks.length ? breaks : undefined,
    stock: parseIntSafe(part.AvailabilityInStock),
    moq: parseIntSafe(part.Min),
    leadTimeDays: leadTextToDays(part.LeadTime),
    packaging: attribute(part, 'Packaging'),
    raw: part,
  };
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

      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          SearchByPartRequest: {
            mouserPartNumber: normalizedMpn,
            partSearchOptions: 'Exact',
          },
        }),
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

      const component = mapComponent(part);
      const offer = mapOffer(part);

      if ((offer.stock ?? 0) <= 0) {
        return { reason: 'out_of_stock', component, offer };
      }

      return { reason: null, component, offer };
    } catch (err) {
      logger.warn({ mpn, source: 'mouser', err }, 'mouser fetch failed');
      return { reason: 'timeout' };
    }
  },
});
