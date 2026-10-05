import type { ProviderAdjustment } from '../../../db/schema/index.js';
import type { FabQuoteProviderSource } from '../../../shared/constants/constants.js';
import type { FabQuoteFailureReason } from '../fab.constants.js';
import type { CreateFabProjectInput } from '../fab-schemas/index.js';

/**
 * The seam every fab-quote API provider (JLCPCB, and later NextPCB / PCBWay) implements, so
 * the quote service fans out over a uniform list and never speaks a vendor's dialect. Each
 * provider owns its own request shaping, signing, and price extraction; it hands back a
 * NORMALISED result — either a price (in the provider's own currency) or a reason there
 * isn't one. A provider NEVER throws for a vendor-side problem: a failure is a recorded
 * `fab_quote_attempts` row, not an exception that fails the customer's project create.
 */

/** A normalised provider outcome — a price, or a reason there is none. Never both. */
export type FabProviderResult =
  | {
      ok: true;
      requestParams: unknown; // exactly what we sent (frozen onto the offer)
      response: unknown; // the provider's raw payload (frozen onto the offer)
      adjustments: ProviderAdjustment[]; // what the provider could not take as configured
      priceWithoutFreight: number; // the board price WITHOUT freight, in `currency`
      freight: number; // freight in `currency` (0 when the provider returns none)
      currency: string; // the price's currency (e.g. 'USD')
    }
  | {
      ok: false;
      reason: FabQuoteFailureReason;
      requestParams?: unknown; // present once we've built the request
      adjustments?: ProviderAdjustment[]; // present once we've built the request
      response?: unknown; // present when the provider answered but yielded no usable price
    };

export type { ProviderAdjustment };

export interface FabQuoteProvider {
  /** The `source` stored on the offer / attempt row (e.g. 'jlcpcb'). */
  readonly source: FabQuoteProviderSource;
  /** Whether this deployment can call the provider at all — lets the service skip it cleanly. */
  readonly isConfigured: () => boolean;
  /** Fetch a normalised quote for a project. Must not throw for a vendor-side failure. */
  readonly fetchQuote: (input: CreateFabProjectInput) => Promise<FabProviderResult>;
}
