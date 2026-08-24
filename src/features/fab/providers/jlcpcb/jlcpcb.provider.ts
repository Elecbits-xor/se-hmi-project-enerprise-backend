import type { CreateFabProjectInput } from '../../fab-schemas/index.js';
import type { FabProviderResult, FabQuoteProvider } from '../fab-provider.types.js';
import { isJlcpcbConfigured, requestJlcpcbQuote } from './jlcpcb.api.js';
import { buildJlcpcbRequest } from './jlcpcb.mapper.js';

/**
 * JLCPCB as a `FabQuoteProvider`: shape the request (mapper), sign + send it (api), and
 * pull the price out of the answer. Everything JLC-specific stays behind this seam so the
 * quote service only ever sees a normalised `FabProviderResult`.
 */

// JLCPCB's overseas Open API always prices in USD and never echoes a currency code, so
// every price it returns is USD.
const JLCPCB_PRICE_CURRENCY = 'USD';

// Freight is the DHL EXPRESS shipping option. JLC returns several carriers in `shipList`
// (including nominal "ship on my own account" rows); we quote DHL specifically, or 0 when
// JLC doesn't offer it for this board.
const DHL_SHIPPING_OPTION = 'DHL EXPRESS';

/**
 * Pull the board price and DHL freight out of a JLCPCB `calculate` answer. The payload shape
 * isn't contractually stable, so this reads defensively: a missing or unparseable board price
 * returns `priceWithoutFreight: null`, which the provider turns into a `no_price` failure
 * rather than a zero-price offer. `priceWithoutFreight` is JLC's board total excluding
 * shipping; `freight` is the DHL option's cost (0 when absent).
 */
const parseJlcpcbQuote = (
  data: unknown,
): {
  priceWithoutFreight: number | null;
  freight: number;
} => {
  const empty = { priceWithoutFreight: null, freight: 0 };
  if (typeof data !== 'object' || data === null) return empty;

  const payload = data as Record<string, unknown>;
  // JLC nests the result under `data` on a success envelope.
  const body = (
    typeof payload.data === 'object' && payload.data !== null ? payload.data : payload
  ) as Record<string, unknown>;

  const numeric = (value: unknown): number | null => {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (
      typeof value === 'string' &&
      value.trim() !== '' &&
      !Number.isNaN(Number(value))
    ) {
      return Number(value);
    }
    return null;
  };

  const price = numeric(body.priceWithoutFreight);

  // Freight = the DHL EXPRESS option's cost; 0 when JLC doesn't return DHL for this board
  // (or returns a non-positive cost — freight is never negative).
  let freight = 0;
  if (Array.isArray(body.shipList)) {
    const dhl = body.shipList.find(
      (s): s is Record<string, unknown> =>
        typeof s === 'object' &&
        s !== null &&
        (s as Record<string, unknown>).options === DHL_SHIPPING_OPTION,
    );
    const dhlCost = dhl ? numeric(dhl.cost) : null;
    if (dhlCost !== null && dhlCost > 0) freight = dhlCost;
  }

  return { priceWithoutFreight: price, freight };
};

export const jlcpcbProvider: FabQuoteProvider = {
  source: 'jlcpcb',
  isConfigured: isJlcpcbConfigured,
  fetchQuote: async (input: CreateFabProjectInput): Promise<FabProviderResult> => {
    // Building the request can throw: the mapper refuses an option JLC has no code for
    // (e.g. the 2D-barcode mark on Copper/Flex). That's a rejected spec, not an outage —
    // record it as invalid_params rather than letting it escape the never-throws contract.
    let request: ReturnType<typeof buildJlcpcbRequest>;
    try {
      request = buildJlcpcbRequest(input);
    } catch {
      return { ok: false, reason: 'invalid_params' };
    }

    const result = await requestJlcpcbQuote(request);
    if (!result.ok) {
      // The client already retried the transient failures; record the reason + what we sent.
      return { ok: false, reason: result.reason, requestParams: request };
    }

    const { priceWithoutFreight, freight } = parseJlcpcbQuote(result.data);
    if (priceWithoutFreight === null || priceWithoutFreight <= 0) {
      // A 200 with no usable price is terminal — retrying the same spec won't help.
      return {
        ok: false,
        reason: 'no_price',
        requestParams: request,
        response: result.data,
      };
    }

    return {
      ok: true,
      requestParams: request,
      response: result.data,
      priceWithoutFreight,
      freight,
      currency: JLCPCB_PRICE_CURRENCY, // JLC overseas prices are always USD
    };
  },
};
