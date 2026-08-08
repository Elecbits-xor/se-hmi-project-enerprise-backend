import { createRazorpayProvider } from './razorpay.js';
import type { PaymentProvider } from './types.js';

/**
 * The active payment provider. Razorpay today; swapping/adding one is a change here plus
 * the new provider file — the payment core depends only on the interface.
 */
export const createPaymentProvider = (): PaymentProvider => createRazorpayProvider();

export type {
  CreateOrderInput,
  PaymentProvider,
  ProviderPayment,
  // ProviderRefund, // PHASE 2 (refunds)
  WebhookEvent,
} from './types.js';
