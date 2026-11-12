import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createPoPiRepository } from '../po-pi/po-pi.repository.js';
import { createProjectsRepository } from '../projects/projects.repository.js';
import { paymentEvents } from '../notifications/emitters/payments.emitter.js';
import { withNotifications } from '../notifications/withNotifications.js';
import { getCheckoutContributor } from './checkout.registry.js';
import { createCheckoutService } from './payment.checkout.service.js';
import { createInvoiceRepository } from './payment.invoice.repository.js';
import { createOrderRepository } from './payment.order.repository.js';
import { createPaymentRepository } from './payment.repository.js';
import type {
  CheckoutInput,
  CheckoutPreviewInput,
  PayInstallmentInput,
  VerifyPaymentInput,
} from './payment.schema.js';
import { createPaymentService } from './payment.service.js';
import { createSettlementRepository } from './payment.settlement.repository.js';
import { createPaymentProvider } from './providers/index.js';

/**
 * HTTP layer for payments (org-scoped, authenticated). The route chain has authenticated
 * the caller and loaded their membership; here we read the resolved context and delegate.
 * This is the composition root: it wires each service with repos bound to the request db.
 * The provider is stateless (HTTP + signatures only), so one instance is shared.
 */
const provider = createPaymentProvider();

const checkoutService = (req: Request) =>
  createCheckoutService({
    provider,
    getContributor: (type) => getCheckoutContributor(req.db, type),
    poPi: createPoPiRepository(req.db),
    projects: createProjectsRepository(req.db),
    orderRepo: createOrderRepository(req.db),
    paymentRepo: createPaymentRepository(req.db),
  });

const basePaymentService = (req: Request) =>
  createPaymentService({
    provider,
    repo: createPaymentRepository(req.db),
    settlement: createSettlementRepository(req.db),
    orderRepo: createOrderRepository(req.db),
    invoices: createInvoiceRepository(req.db),
    projects: createProjectsRepository(req.db),
  });

/** The service, announcing a captured payment. */
const paymentService = (req: Request) =>
  withNotifications(basePaymentService(req), paymentEvents);

export const paymentController = {
  /** Start a checkout: create the order and the provider order for the first part. */
  checkout: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const data: CheckoutInput = req.body;
    const result = await checkoutService(req).createCheckout(
      { orgId: req.membership.orgId, membershipId: req.membership.membershipId },
      data,
    );

    res.status(201).json(result);
  },

  /**
   * What a checkout would cost, without starting one.
   *
   * 200 rather than 201: nothing is created. A POST all the same, because the basket is a body —
   * the segments and their payloads — not something that fits in a query string.
   */
  checkoutPreview: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const data: CheckoutPreviewInput = req.body;
    res.json(
      await checkoutService(req).previewCheckout({ orgId: req.membership.orgId }, data),
    );
  },

  /** Open a provider order for a specific pending installment (installments 2..N of a split). */
  payInstallment: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { installmentId } = req.params;
    if (!isUuid(installmentId)) throw createError(400, 'Invalid installment id');

    const data: PayInstallmentInput = req.body;
    const result = await checkoutService(req).payInstallment(
      { orgId: req.membership.orgId },
      installmentId,
      data,
    );

    res.status(201).json(result);
  },

  /** Verify the browser success callback (signature) and reflect the payment. */
  verify: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const data: VerifyPaymentInput = req.body;
    res.json(
      await paymentService(req).verifyCallback(
        req.membership.orgId,
        data,
        req.membership.membershipId,
      ),
    );
  },

  /** Poll a payment's current status. */
  getPayment: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { id } = req.params;
    if (!isUuid(id)) throw createError(400, 'Invalid payment id');

    res.json(await paymentService(req).getPayment(req.membership.orgId, id));
  },

  /** The whole payment summary for a project (drives the checkout gate). */
  getProjectPaymentSummary: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    res.json(
      await paymentService(req).getProjectPaymentSummary(req.membership.orgId, projectId),
    );
  },

  /** A single receipt's detail (this payment + order paid/due + the installment it settled). */
  getReceipt: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { id } = req.params;
    if (!isUuid(id)) throw createError(400, 'Invalid receipt id');

    res.json(await paymentService(req).getReceipt(req.membership.orgId, id));
  },

  /** The vendor's view of a project's payments: its own orders on it, and their receipts. */
  getProjectPaymentSummaryForVendor: async (
    req: Request,
    res: Response,
  ): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    res.json(
      await paymentService(req).getProjectPaymentSummaryForVendor(
        req.membership.orgId,
        projectId,
      ),
    );
  },

  /** One receipt for an order this vendor sells. */
  getReceiptForVendor: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { id } = req.params;
    if (!isUuid(id)) throw createError(400, 'Invalid receipt id');

    res.json(await paymentService(req).getReceiptForVendor(req.membership.orgId, id));
  },
};
