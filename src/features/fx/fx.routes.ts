import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { fxController } from './fx.controller.js';

/**
 * Exchange-rate routes (mounted portal-neutrally at /api/v1/fx — see routes/neutral). A rate is
 * not tenant data and belongs to no front door: the customer portal converts prices for display,
 * the vendor portal shows what its quote looks like to the buyer, and both read the same number.
 *
 * Authenticated but NOT org-scoped, so `loadMembership` must not run here — it resolves `:orgId`
 * from the path, which this route does not have.
 *
 *   GET /rates   -> 200 { rates: [{ fromCurrency, toCurrency, rate, asOf, source, isStale }] }
 *                   Every supported pair, both directions. Read once per session and convert
 *                   client-side; amounts in REQUESTS stay in their own currency.
 */
export const fxRoutes = Router();

fxRoutes.use(authenticate);
fxRoutes.get('/rates', fxController.listRates);
