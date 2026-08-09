import type { RequestHandler } from 'express';
import createError from 'http-errors';
import { createPaymentProvider } from './providers/index.js';

/**
 * Boundary guard for the payment API: reject calls with 503 when the provider isn't
 * configured (keys missing) — a single choke point on the payment router so services can
 * assume a configured provider instead of each re-checking. The app still boots without
 * keys; only payment endpoints fail, and with a clear error rather than one surfacing deep
 * in a provider HTTP call. The provider is stateless, so one shared instance is fine.
 */
const provider = createPaymentProvider();

export const requirePaymentsConfigured: RequestHandler = (_req, _res, next) => {
  if (!provider.isConfigured()) {
    throw createError(503, 'Payments are not configured', {
      code: 'PAYMENTS_UNAVAILABLE',
    });
  }
  next();
};
