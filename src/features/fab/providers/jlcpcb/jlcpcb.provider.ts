import type { CreateFabProjectInput } from '../../fab-schemas/index.js';
import type { FabProviderResult, FabQuoteProvider } from '../fab-provider.types.js';
import { isJlcpcbConfigured, requestJlcpcbQuote } from './jlcpcb.api.js';
import { UnsupportedBoardOption } from './jlcpcb.adjustments.js';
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
    // Building the request can throw: the mapper refuses an option JLCPCB has no code for
    // (e.g. either order-number mark). That's a rejected spec, not an outage — record it
    // rather than letting it escape the never-throws contract.
    //
    // The message is kept. It names the option, and it is the only description of the
    // refusal that exists: past this point the run collapses to a `reason`, and
    // `invalid_params` with an empty response is what made the original mark-on-PCB bug
    // take a live API probe to diagnose.
    //
    // A deliberate refusal (`VENDOR_OPTION_UNSUPPORTED`) is a rejected spec; anything else
    // out of the mapper is OUR bug — a missing lookup, a bad narrowing — and must not be
    // filed as though the customer chose badly.
    let built: ReturnType<typeof buildJlcpcbRequest>;
    try {
      built = buildJlcpcbRequest(input);
    } catch (error) {
      /*
       * Only a BLOCKING option reaches here now — one that changes the board's electrical or
       * material identity. Everything cosmetic is substituted and recorded instead, which is
       * why this integration used to produce nothing but `invalid_params`.
       *
       * The offending option is named on the attempt. "The parameters were bad" is not a
       * thing anyone can act on; "JLCPCB does not support surfaceFinish immersion_silver" is.
       */
      const unsupported = error instanceof UnsupportedBoardOption;
      return {
        ok: false,
        reason: unsupported ? 'invalid_params' : 'server_error',
        response: {
          source: 'mapper',
          error: error instanceof Error ? error.message : 'request mapping failed',
          ...(unsupported
            ? { param: error.param, requested: error.requested, blocking: true }
            : {}),
        },
      };
    }

    const { request, adjustments } = built;

    const result = await requestJlcpcbQuote(request);
    if (!result.ok) {
      // The client already retried the transient failures; record the reason, what we sent,
      // and whatever JLCPCB said back — `response` is null only when it never answered.
      return {
        ok: false,
        reason: result.reason,
        requestParams: request,
        adjustments,
        response: result.data ?? (result.detail ? { error: result.detail } : undefined),
      };
    }

    const { priceWithoutFreight, freight } = parseJlcpcbQuote(result.data);
    if (priceWithoutFreight === null || priceWithoutFreight <= 0) {
      // A 200 with no usable price is terminal — retrying the same spec won't help.
      return {
        ok: false,
        reason: 'no_price',
        requestParams: request,
        adjustments,
        response: result.data,
      };
    }

    return {
      ok: true,
      requestParams: request,
      // What JLC could not take as configured. Empty means the price is for exactly the board
      // the customer specified; anything in it means the price is for a near neighbour, and
      // whoever forwards the quote has to decide whether that is the same board.
      adjustments,
      response: result.data,
      priceWithoutFreight,
      freight,
      currency: JLCPCB_PRICE_CURRENCY, // JLC overseas prices are always USD
    };
  },
};
