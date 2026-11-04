import createError from 'http-errors';
import { logger } from '../../config/logger.js';
import type { ProjectsRepository } from '../projects/projects.repository.js';
import { toPaymentStatusDto, toProjectPaymentSummary, toReceipt } from './payment.dto.js';
import type { InvoiceRepository } from './payment.invoice.repository.js';
import type { OrderRepository } from './payment.order.repository.js';
import type { PaymentRepository } from './payment.repository.js';
import type {
  PaymentStatusDto,
  ProjectPaymentSummaryDto,
  ReceiptDto,
  VerifyPaymentInput,
} from './payment.schema.js';
import type { SettlementRepository } from './payment.settlement.repository.js';
import type { PaymentProvider, ProviderPayment } from './providers/index.js';

/**
 * Read side of the money plane: the browser success-callback verification and the status
 * poll. Verify CONFIRMS the payment with the provider (fetchPayment) and reflects that
 * authoritative status through the same idempotent settlement path the webhook uses — so
 * verify doubles as a backup when a webhook is delayed or undelivered. If the provider is
 * unreachable it falls back to an optimistic `authorized` nudge. Dependencies are injected
 * (the controller binds the repos to the request-scoped db).
 */
export const createPaymentService = (deps: {
  provider: PaymentProvider;
  repo: PaymentRepository;
  settlement: SettlementRepository;
  orderRepo: OrderRepository;
  invoices: Pick<
    InvoiceRepository,
    | 'findReceiptDetail'
    | 'listReceiptsByProject'
    | 'findReceiptDetailForSeller'
    | 'listReceiptsByProjectForSeller'
  >;
  projects: ProjectsRepository;
}) => {
  const { provider, repo, settlement, orderRepo, invoices, projects } = deps;

  // `_membershipId` names who paid; only the notification wrapper reads it (by position).
  const verifyCallback = async (
    orgId: string,
    input: VerifyPaymentInput,
    _membershipId?: string,
  ): Promise<PaymentStatusDto> => {
    const ok = provider.verifyCallbackSignature({
      providerOrderId: input.providerOrderId,
      providerPaymentId: input.providerPaymentId,
      signature: input.signature,
    });
    if (!ok) {
      throw createError(400, 'Invalid payment signature', {
        code: 'PAYMENT_BAD_SIGNATURE',
      });
    }

    const payment = await repo.findByProviderOrderId(input.providerOrderId);
    // Tenant isolation: a valid signature still only maps to the caller's own payment.
    if (!payment || payment.orgId !== orgId) {
      throw createError(404, 'Payment not found');
    }

    // Confirm the real status with the provider, then reflect it via the shared settlement
    // path (idempotent — a racing webhook can't be double-applied). If the provider call
    // fails, fall back to the optimistic nudge so the frontend still gets a status.
    let providerPayment: ProviderPayment | undefined;
    try {
      providerPayment = await provider.fetchPayment(input.providerPaymentId);
    } catch (err) {
      logger.warn(
        { err, paymentId: payment.id },
        'fetchPayment failed on verify; falling back to optimistic nudge',
      );
    }

    if (providerPayment) {
      const outcome = await settlement.reconcile(payment, providerPayment);
      if (outcome.kind === 'amount_mismatch') {
        logger.error(
          { paymentId: payment.id },
          'verify capture amount mismatch — not settled, needs investigation',
        );
      }
    } else {
      await repo.markAuthorizedIfPending(payment.id, input.providerPaymentId);
    }

    logger.info({ paymentId: payment.id }, 'payment callback verified');
    // Return the freshest state (settlement/nudge ran on its own row read).
    const current = await repo.findById(orgId, payment.id);
    return toPaymentStatusDto(current ?? payment);
  };

  const getPayment = async (orgId: string, id: string): Promise<PaymentStatusDto> => {
    const payment = await repo.findById(orgId, id);
    if (!payment) throw createError(404, 'Payment not found');
    return toPaymentStatusDto(payment);
  };

  /**
   * The whole payment picture for a project: its live order (if any), paid/due split, and
   * the installment + payment breakdown, GROUPED BY VENDOR. Feeds the "proceed to checkout" gate
   * (`orders.length` / `isFullyPaid`) and a per-project payments view. `orders` is empty when the
   * project has nothing live — never checked out, or every order was cancelled/expired.
   */
  const getProjectPaymentSummary = async (
    orgId: string,
    projectId: string,
  ): Promise<ProjectPaymentSummaryDto> => {
    // 404 on a project that isn't the caller's — don't leak existence across tenants.
    if (!(await projects.findById(orgId, projectId))) {
      throw createError(404, 'Project not found');
    }
    // Receipts span the project's whole history (any past order), so they're fetched
    // independently of the live order — a project with no live order can still have receipts
    // from an earlier fully-paid one.
    const receipts = await invoices.listReceiptsByProject(orgId, projectId);
    const live = await orderRepo.listActiveByProject(orgId, projectId);
    // One installment + payment read per order: they belong to different vendors, so they cannot
    // share a query. Concurrent, and bounded by the number of vendors on the project.
    const orders = await Promise.all(
      live.map(async (row) => {
        const [installments, payments] = await Promise.all([
          orderRepo.listInstallments(row.order.id),
          repo.findByOrder(row.order.id),
        ]);
        return { ...row, installments, payments };
      }),
    );
    return toProjectPaymentSummary(projectId, orders, receipts);
  };

  /** One receipt (with its order + installment context), scoped to the caller's org. */
  const getReceipt = async (orgId: string, id: string): Promise<ReceiptDto> => {
    const detail = await invoices.findReceiptDetail(orgId, id);
    if (!detail) throw createError(404, 'Receipt not found');
    return toReceipt(detail);
  };

  /*
   * The vendor's side of the same two reads: what its customer has paid towards this project,
   * and one receipt. Read-only — paying is the buyer's. The project is not looked up first, the
   * way the buyer's read does: a vendor does not own the project, and scoping every row by the
   * order's seller already means another org's payments cannot come back. A project with no
   * order from this vendor yet is a normal state, answered with an empty summary.
   */
  const getProjectPaymentSummaryForVendor = async (
    vendorOrgId: string,
    projectId: string,
  ): Promise<ProjectPaymentSummaryDto> => {
    const receipts = await invoices.listReceiptsByProjectForSeller(
      vendorOrgId,
      projectId,
    );
    const live = await orderRepo.listActiveByProjectForSeller(vendorOrgId, projectId);
    const orders = await Promise.all(
      live.map(async (row) => {
        const [installments, payments] = await Promise.all([
          orderRepo.listInstallments(row.order.id),
          repo.findByOrder(row.order.id),
        ]);
        return { ...row, installments, payments };
      }),
    );
    return toProjectPaymentSummary(projectId, orders, receipts);
  };

  const getReceiptForVendor = async (
    vendorOrgId: string,
    id: string,
  ): Promise<ReceiptDto> => {
    const detail = await invoices.findReceiptDetailForSeller(vendorOrgId, id);
    if (!detail) throw createError(404, 'Receipt not found');
    return toReceipt(detail);
  };

  return {
    verifyCallback,
    getPayment,
    getProjectPaymentSummary,
    getReceipt,
    getProjectPaymentSummaryForVendor,
    getReceiptForVendor,
  };
};

export type PaymentService = ReturnType<typeof createPaymentService>;
