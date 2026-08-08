import express, { Router } from 'express';
import { paymentWebhookController } from './payment.webhook.controller.js';

/**
 * Public, provider-signed webhook routes (mounted at /api/v1/webhooks, BEFORE the global
 * express.json()). The body is parsed as a RAW Buffer so the HMAC signature can be checked
 * against the exact bytes received — JSON round-tripping would change them and break it.
 *
 *   POST /razorpay   Razorpay payment/refund events (source of truth for settlement)
 */
export const paymentWebhookRoutes = Router();

paymentWebhookRoutes.post(
  '/razorpay',
  express.raw({ type: '*/*' }),
  paymentWebhookController.razorpay,
);
