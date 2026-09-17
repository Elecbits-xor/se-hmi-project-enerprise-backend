import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonResponse } from '../../docs/helpers.js';
import { fxRateListSchema } from './fx.schema.js';

/** OpenAPI registration for the portal-neutral exchange-rate read. */
export const registerFxDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: '/fx/rates',
    tags: ['FX'],
    summary: 'Exchange rates for displaying prices in another currency',
    description:
      'Every supported pair, both directions (`INR` and `USD` today). Read this once per ' +
      'session and convert **for display only**.\n\n' +
      '**Amounts in requests and responses stay in their own currency.** A quote is stored and ' +
      'returned in the currency the vendor wrote it in; this endpoint only lets a screen show ' +
      'the buyer roughly what that is in theirs. **Never send a converted amount back** — the ' +
      'server bills from the stored figure, converting at checkout on a rate it freezes onto the ' +
      'order, so a client-side number could never be the charge.\n\n' +
      '`rate` reads as *1 `fromCurrency` = `rate` `toCurrency`*.\n\n' +
      '**`asOf` is part of the answer, not decoration.** Reference rates are published on working ' +
      'days, so a Monday response legitimately carries Friday’s rate. Show it — "approx., at the ' +
      'rate of 12 Sep" — rather than presenting a converted figure as today’s price. `isStale` ' +
      'is `true` when the rate is more than three days old, which means the nightly refresh has ' +
      'stopped rather than that a weekend has passed.\n\n' +
      'The rates are **mid-market**. What a bank or card network actually gives on a conversion ' +
      'is a percent or two less, so these are indicative, not a promise.',
    security: [{ bearerAuth: [] }],
    responses: {
      200: jsonResponse('The supported rates, as of today', fxRateListSchema),
      401: errorResponse('Missing, invalid, or expired token'),
      422: errorResponse('No rate stored for a supported pair yet'),
      default: errorResponse('Unexpected error'),
    },
  });
};
