import type { orderItems } from '../../db/schema/index.js';

/**
 * The checkout extension seam (see docs/12 §2–§2.5). Each service implements a
 * `CheckoutContributor` (validate its slice of the payload → produce frozen billing
 * lines) and a `FulfilmentHandler` (do the service's work once its lines are paid),
 * registered in checkout.registry.ts. The payment/order core never learns service
 * specifics — it only calls these. Adding a service is a new pair + one registry entry.
 */

/**
 * A billing line a contributor produces, pre-insert. Order/installment ids and the row
 * id are assigned by the commercial repo, so they're omitted here. The shape is derived
 * from the `order_items` insert type, so a schema change surfaces here at compile time.
 */
export type OrderItemDraft = Omit<
  typeof orderItems.$inferInsert,
  'id' | 'orderId' | 'installmentId' | 'createdAt'
>;

/** What a contributor needs. `projectId` is the order's project (required on every
 *  checkout, org-validated by the core), so a service that IS a project (e.g. assembly)
 *  needs no payload. `payload` is this service's own segment payload, which the contributor
 *  narrows with its own Zod schema. The contributor is already built with the request/tx
 *  db (see the registry), so the db isn't passed again here. */
export interface CheckoutContext {
  orgId: string;
  projectId: string;
  /** The vendor whose basket is being paid for. A contributor must bill only that vendor's lines:
   *  an order records one `seller_org_id`, so items from another vendor would contradict it. */
  vendorOrgId: string;
  payload: unknown;
}

export interface CheckoutContributor {
  /** Validate the segment payload and build this service's frozen order_items. */
  buildItems(ctx: CheckoutContext): Promise<OrderItemDraft[]>;
}

// --- PAYMENTS PHASE 2 (fulfilment) — re-enable later ---
// A FulfilmentHandler does the service's work for a settled line (idempotent); `refId` is
// the line's `ref_id` — the service's own detail row. Dispatched on full payment (PHASE 2).
// export interface FulfilmentHandler {
//   fulfil(refId: string): Promise<void>;
// }
// --- end PHASE 2 ---
