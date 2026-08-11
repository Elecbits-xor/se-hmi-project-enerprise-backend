import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  checkoutResponseSchema,
  checkoutSchema,
  paymentStatusSchema,
  projectPaymentSummarySchema,
  verifyPaymentSchema,
} from './payment.schema.js';

/** OpenAPI registration for the payment routes. */
export const registerPaymentDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/payments/checkout',
    tags: ['Payments'],
    summary: 'Start a checkout (create order + proforma invoice + provider order)',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid() }),
      body: jsonBody(checkoutSchema),
    },
    responses: {
      201: jsonResponse('Checkout created', checkoutResponseSchema),
      400: errorResponse('Invalid request, empty cart, or installment mismatch'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of the org'),
      404: errorResponse(
        'Billing profile / shipping address / referenced item not found',
      ),
      409: errorResponse('A referenced offer is no longer purchasable'),
      503: errorResponse('Payments are not configured'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/payments/verify',
    tags: ['Payments'],
    summary: 'Verify the browser success callback (signature) — optimistic',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid() }),
      body: jsonBody(verifyPaymentSchema),
    },
    responses: {
      200: jsonResponse('Payment status after verification', paymentStatusSchema),
      400: errorResponse('Invalid signature or request body'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of the org'),
      404: errorResponse('Payment not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/payments/{id}',
    tags: ['Payments'],
    summary: "Poll a payment's status",
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), id: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse('Payment status', paymentStatusSchema),
      400: errorResponse('Invalid organization or payment id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of the org'),
      404: errorResponse('Payment not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/payments/project/{projectId}',
    tags: ['Payments'],
    summary: "A project's whole payment summary (order, paid/due, installments)",
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({
        orgId: z.string().uuid(),
        projectId: z.string().uuid(),
      }),
    },
    responses: {
      200: jsonResponse('Project payment summary', projectPaymentSummarySchema),
      400: errorResponse('Invalid organization or project id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of the org'),
      404: errorResponse('Project not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  // Public, provider-signed webhook. No bearer auth — the HMAC signature (verified against
  // the raw body) is the authentication. The body is the provider's own event envelope.
  registry.registerPath({
    method: 'post',
    path: '/webhooks/razorpay',
    tags: ['Payments'],
    summary: 'Razorpay webhook (payment/refund events; source of truth for settlement)',
    request: {
      body: jsonBody(z.object({}).passthrough().openapi('RazorpayWebhookEvent')),
    },
    responses: {
      200: jsonResponse(
        'Acknowledged',
        z.object({ received: z.boolean() }).openapi('WebhookAck'),
      ),
      400: errorResponse('Invalid webhook signature or malformed body'),
      default: errorResponse('Unexpected error'),
    },
  });
};
