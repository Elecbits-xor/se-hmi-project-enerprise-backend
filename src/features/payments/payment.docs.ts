import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  checkoutPreviewResponseSchema,
  checkoutPreviewSchema,
  checkoutResponseSchema,
  checkoutSchema,
  payInstallmentSchema,
  paymentStatusSchema,
  projectPaymentSummarySchema,
  receiptSchema,
  verifyPaymentSchema,
} from './payment.schema.js';

/** OpenAPI registration for the payment routes. */
export const registerPaymentDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/payments/checkout',
    tags: ['Payments'],
    summary:
      'Start a checkout (create the order + the provider order for the first part)',
    description:
      'Freezes the accepted quote into an order and opens the first payment.\n\n' +
      '**The order is billed in the currency it was quoted in.** It used to be billed in INR ' +
      'whatever the quote said, converted on the stored rate of the day — so a `$2,934` quote ' +
      'was charged as its rupee equivalent, and a split could not be composed because the ' +
      'client was dividing a total that did not exist. The settlement currency is now derived ' +
      'from the basket, and the rate applied, its date and its source are still recorded on ' +
      'every order line (an identity rate, while an order settles where it was quoted) so the ' +
      'charge can be explained later.\n\n' +
      'The refusals below guard that derivation, because each alternative is a wrong amount ' +
      'billed silently:\n\n' +
      '- `422 OFFER_CURRENCY_MISSING` — an offer carries no currency, so there is nothing to ' +
      'convert from. Previously assumed USD, which billed an unmarked rupee price at ~95x.\n' +
      '- `422 CHECKOUT_CURRENCY_MISSING` — the basket has billable lines and nothing saying ' +
      'what they are priced in. Distinct from `CHECKOUT_EMPTY`, which is a basket with nothing ' +
      'in it: this one has lines nobody can put a price on, and answering it with the other ' +
      'would send a caller hunting for a missing item that is sitting right there. There is no ' +
      'fallback currency by design — defaulting would bill real lines in a currency no quote ' +
      'states.\n' +
      '- `409 CHECKOUT_CURRENCY_MIXED` — the basket mixes currencies, within one service or ' +
      'across segments. An order records one currency and one total; summing a mixture into ' +
      'them would bill a number no quote states. Converting instead is not the fallback: every ' +
      'stored rate runs to INR, so the only mixture that could be settled is one that happens ' +
      'to include rupees.\n' +
      '- `422 CURRENCY_NOT_SUPPORTED` — the quote is priced in a currency this platform cannot ' +
      'bill (only `INR` and `USD` today). Reachable where a provider quotes in its own ' +
      'currency.\n' +
      '- `422 FX_RATE_MISSING` — no rate is stored for that currency yet (see ' +
      '`GET /api/v1/fx/rates`). Unreachable while an order settles in the currency it was ' +
      'quoted in, since that conversion is an identity and reads no rate at all; it is part of ' +
      'the contract because settling elsewhere is one argument away.\n' +
      '- `422 FX_RATE_STALE` — the newest stored rate is more than three days old, so the ' +
      'nightly refresh has stopped. A screen may show an old rate and label it; an invoice may ' +
      'not. Unreachable today for the same reason as above.\n' +
      '- `422 OFFER_LINE_UNIDENTIFIED` — a sourcing offer resolves to no part at all, neither ' +
      'through the catalogue nor through the BOM line it was quoted against. It used to bill as ' +
      '“Component”, which reached the invoice and the goods-in receipt naming nothing.',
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
      409: errorResponse(
        'A referenced offer is no longer purchasable, or the basket mixes currencies',
      ),
      422: errorResponse(
        'An offer or the basket has no currency, or an unsupported one, the FX rate is missing ' +
          'or too old to bill on, or the quote does not add up',
      ),
      503: errorResponse('Payments are not configured'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/payments/checkout/preview',
    tags: ['Payments'],
    summary: 'Price a checkout without creating one',
    description:
      'What the basket above would be charged, creating nothing — no order, no reservation, ' +
      'no side effects.\n\n' +
      'It exists so a client can compose an installment schedule against the figure that will ' +
      'actually be billed rather than the one its quote happens to show. The parts of a split ' +
      'must sum **exactly** to the order total or `POST /checkout` is a `400 ' +
      'CHECKOUT_INSTALLMENTS_MISMATCH`, and that total is the server’s own — re-derived from ' +
      'the stored offers. It runs the very same derivation the checkout runs, so the two ' +
      'cannot disagree by construction.\n\n' +
      '`200` rather than `201`: nothing is created. A POST all the same, because the basket is ' +
      'a body — the segments and their payloads — not something that fits in a query string.\n\n' +
      '**It does not run the PO/PI gate.** This answers “how much”, and a buyer reading a ' +
      'schedule has not asked to be told their handshake is incomplete — `POST /checkout` ' +
      'refuses that on its own, naming the step still outstanding. The one thing this does ' +
      'reject is an empty basket, because there is no honest total for one.\n\n' +
      'All amounts are integer minor units of `currency`, which is the ORDER’s currency — the ' +
      'one it was quoted in. `minInstallmentAmount` and `maxInstallments` ride along so a ' +
      'client keeps no copy of the provider’s floor or of this endpoint’s own cap: they are ' +
      'facts about THIS basket, so a small order honestly reports that it cannot be divided ' +
      'and a large one is never offered a split the checkout would then refuse.\n\n' +
      'The currency refusals are the checkout’s, and reach this endpoint unchanged — the ' +
      'contributors that raise them are the same ones.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid() }),
      body: jsonBody(checkoutPreviewSchema),
    },
    responses: {
      200: jsonResponse(
        'What this basket would be charged',
        checkoutPreviewResponseSchema,
      ),
      400: errorResponse('Invalid request, or the basket has no billable items'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of the org'),
      404: errorResponse('Project not found, or a referenced item does not exist'),
      409: errorResponse(
        'A referenced offer is no longer purchasable, or the basket mixes currencies',
      ),
      422: errorResponse(
        'An offer or the basket has no currency, or an unsupported one, the FX rate is missing ' +
          'or too old to bill on, or the quote does not add up',
      ),
      503: errorResponse('Payments are not configured'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/payments/installments/{installmentId}/pay',
    tags: ['Payments'],
    summary: 'Open the provider order for a later installment (2..N of a split)',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({
        orgId: z.string().uuid(),
        installmentId: z.string().uuid(),
      }),
      body: jsonBody(payInstallmentSchema),
    },
    responses: {
      201: jsonResponse(
        'Provider order opened for the installment',
        checkoutResponseSchema,
      ),
      400: errorResponse('Invalid organization or installment id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of the org'),
      404: errorResponse('Installment not found'),
      409: errorResponse(
        'Order not payable, installment already settled/cancelled, or an earlier installment is still unpaid',
      ),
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
    summary:
      "A project's whole payment summary (order, paid/due, installments, receipts)",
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

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/payments/receipts/{id}',
    tags: ['Payments'],
    summary: "A single receipt's detail (this payment + order paid/due + installment)",
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), id: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse('Receipt', receiptSchema),
      400: errorResponse('Invalid organization or receipt id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of the org'),
      404: errorResponse('Receipt not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/vendor/orgs/{orgId}/payments/project/{projectId}',
    tags: ['Payments'],
    summary:
      "What the customer has paid towards this vendor's orders on a project (orders, installments, receipts)",
    description:
      'Read-only, and scoped by the order seller: only orders where the caller is the vendor come ' +
      'back. A project with no order from this vendor yet returns an empty summary.',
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
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/vendor/orgs/{orgId}/payments/receipts/{id}',
    tags: ['Payments'],
    summary: 'One receipt for an order this vendor sells',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), id: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse('Receipt', receiptSchema),
      400: errorResponse('Invalid organization or receipt id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of the org'),
      404: errorResponse('Receipt not found, or not for an order this vendor sells'),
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
