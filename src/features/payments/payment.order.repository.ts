import { and, asc, eq, lt, notInArray } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbClient } from '../../db/client.js';
import {
  orderInstallments,
  orderItems,
  organizations,
  orders,
  type OrderInstallmentRow,
  type OrderItemRow,
  type OrderRow,
} from '../../db/schema/index.js';
import type { OrderItemDraft } from './checkout.types.js';
import { createNumberingRepository } from './payment.numbering.repository.js';

/**
 * Commercial-plane data access: orders, their billing lines, and their installments. The
 * only place these tables are written, and — following the house convention (see
 * auth/invitations/component-sourcing) — the place that OWNS the checkout transaction: the
 * service orchestrates and hands this a fully-computed draft; `createOrder` performs the
 * atomic multi-table write. Reads are org-scoped for tenant isolation.
 */

/** An installment to insert (order id + row id assigned by the repo). */
export type InstallmentDraft = Omit<
  typeof orderInstallments.$inferInsert,
  'id' | 'orderId' | 'createdAt' | 'updatedAt'
>;

/** Everything needed to persist a checkout atomically. `order` omits the fields the repo
 *  assigns (id/number/timestamps); `series` is the numbering series (e.g. financial year)
 *  for the order number, allocated inside the transaction so a rollback releases it. */
export type CreateOrderInput = {
  order: Omit<
    typeof orders.$inferInsert,
    'id' | 'orderNumber' | 'createdAt' | 'updatedAt'
  >;
  series: string;
  installments: InstallmentDraft[];
  items: OrderItemDraft[];
};

// The order's two parties come from the same table, so each join needs its own name.
const sellerOrg = alias(organizations, 'seller_org');
const buyerOrg = alias(organizations, 'buyer_org');

/** A live order with both its parties — the read the payment summaries are built from. */
export type OrderWithParties = {
  order: OrderRow;
  vendorOrg: { id: string; name: string };
  customerOrg: { id: string; name: string };
};

export const createOrderRepository = (db: DbClient) => ({
  /**
   * Persist a checkout in ONE transaction: allocate the order number (gap-free — it rolls
   * back with the tx), then write the order, its installments, and its billing lines. The
   * numbering repo is composed on the tx handle so the number and the rows commit together.
   * Returns the order and its first installment (the first payable).
   */
  createOrder: async (
    input: CreateOrderInput,
  ): Promise<{ order: OrderRow; firstInstallment: OrderInstallmentRow }> =>
    db.transaction(async (tx) => {
      const numbering = createNumberingRepository(tx);
      const orderNumber = (
        await numbering.allocate({
          kind: 'order',
          series: input.series,
          prefix: `ORD/${input.series}/`,
        })
      ).number;

      const [order] = await tx.orm
        .insert(orders)
        .values({ ...input.order, orderNumber })
        .returning();

      const installments = input.installments.length
        ? await tx.orm
            .insert(orderInstallments)
            .values(input.installments.map((d) => ({ ...d, orderId: order.id })))
            .returning()
        : [];
      if (input.items.length) {
        await tx.orm
          .insert(orderItems)
          .values(input.items.map((d) => ({ ...d, orderId: order.id })));
      }

      return { order, firstInstallment: installments[0] };
    }),

  updateOrder: async (
    id: string,
    patch: Partial<typeof orders.$inferInsert>,
  ): Promise<OrderRow> => {
    const [row] = await db.orm
      .update(orders)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(orders.id, id))
      .returning();
    return row;
  },

  findInstallment: async (id: string): Promise<OrderInstallmentRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(orderInstallments)
      .where(eq(orderInstallments.id, id))
      .limit(1);
    return rows[0];
  },

  updateInstallment: async (
    id: string,
    patch: Partial<typeof orderInstallments.$inferInsert>,
  ): Promise<OrderInstallmentRow> => {
    const [row] = await db.orm
      .update(orderInstallments)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(orderInstallments.id, id))
      .returning();
    return row;
  },

  /** An order's installments in schedule order (the per-project payment breakdown). */
  listInstallments: async (orderId: string): Promise<OrderInstallmentRow[]> =>
    db.orm
      .select()
      .from(orderInstallments)
      .where(eq(orderInstallments.orderId, orderId))
      .orderBy(asc(orderInstallments.sequence)),

  /** All billing lines of an order (for fulfilment dispatch). */
  findItems: async (orderId: string): Promise<OrderItemRow[]> =>
    db.orm.select().from(orderItems).where(eq(orderItems.orderId, orderId)),

  /** An order scoped to its org (tenant isolation). */
  findById: async (orgId: string, id: string): Promise<OrderRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(orders)
      .where(and(eq(orders.id, id), eq(orders.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  /** A LIVE order for one (project, SELLER), if any — the checkout guard against ordering the
   *  same vendor's basket twice. Mirrors `uq_active_order_per_project_seller` exactly, so the
   *  service 409s on the case the database would also refuse, and permits the one it allows: a
   *  second vendor on the same project. */
  findActiveByProjectSeller: async (
    orgId: string,
    projectId: string,
    sellerOrgId: string,
  ): Promise<OrderRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(orders)
      .where(
        and(
          eq(orders.orgId, orgId),
          eq(orders.projectId, projectId),
          eq(orders.sellerOrgId, sellerOrgId),
          notInArray(orders.status, ['cancelled', 'expired']),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /** EVERY live order on a project, with the seller's name — one per vendor the customer has
   *  checked out with. The payments summary used to read a single one, which returned an
   *  arbitrary vendor's order once a project could be bought from several (docs/23 §17). */
  listActiveByProject: async (
    orgId: string,
    projectId: string,
  ): Promise<OrderWithParties[]> => {
    const rows = await db.orm
      .select({ order: orders, vendorName: sellerOrg.name, customerName: buyerOrg.name })
      .from(orders)
      .innerJoin(sellerOrg, eq(sellerOrg.id, orders.sellerOrgId))
      .innerJoin(buyerOrg, eq(buyerOrg.id, orders.orgId))
      .where(
        and(
          eq(orders.orgId, orgId),
          eq(orders.projectId, projectId),
          notInArray(orders.status, ['cancelled', 'expired']),
        ),
      )
      .orderBy(asc(orders.createdAt));
    return rows.map((r) => ({
      order: r.order,
      vendorOrg: { id: r.order.sellerOrgId, name: r.vendorName },
      customerOrg: { id: r.order.orgId, name: r.customerName },
    }));
  },

  /**
   * The same live orders, seen from the SELLER's side: the ones on this project where the caller
   * is the vendor. Scoped by `seller_org_id` rather than `org_id` (the buyer), so a vendor on a
   * component-sourcing project — one order per vendor — reads its own order and never another's.
   */
  listActiveByProjectForSeller: async (
    sellerOrgId: string,
    projectId: string,
  ): Promise<OrderWithParties[]> => {
    const rows = await db.orm
      .select({ order: orders, vendorName: sellerOrg.name, customerName: buyerOrg.name })
      .from(orders)
      .innerJoin(sellerOrg, eq(sellerOrg.id, orders.sellerOrgId))
      .innerJoin(buyerOrg, eq(buyerOrg.id, orders.orgId))
      .where(
        and(
          eq(orders.sellerOrgId, sellerOrgId),
          eq(orders.projectId, projectId),
          notInArray(orders.status, ['cancelled', 'expired']),
        ),
      )
      .orderBy(asc(orders.createdAt));
    return rows.map((r) => ({
      order: r.order,
      vendorOrg: { id: r.order.sellerOrgId, name: r.vendorName },
      customerOrg: { id: r.order.orgId, name: r.customerName },
    }));
  },

  /**
   * Like findById but takes a row-level lock (SELECT … FOR UPDATE). Used inside the
   * settlement transaction so concurrent captures on the SAME order serialize — without
   * it, two captures reading the same `amount_paid` and writing it back would lose one
   * installment's credit. Must be called within a transaction (the repo built with `tx`).
   */
  findByIdForUpdate: async (orgId: string, id: string): Promise<OrderRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(orders)
      .where(and(eq(orders.id, id), eq(orders.orgId, orgId)))
      .limit(1)
      .for('update');
    return rows[0];
  },

  /** Unpaid orders past their expiry — the reconciliation sweep marks these `expired`.
   *
   *  `open` + `unpaid` is exactly what the single `awaiting_payment` used to mean: live, with
   *  nothing captured yet. An order with even one installment settled is `partially_paid` and so
   *  is never swept, which is the behaviour this replaces, not a change to it (docs/28 §3.1). */
  findExpirableOrders: async (now: Date, limit = 100): Promise<OrderRow[]> =>
    db.orm
      .select()
      .from(orders)
      .where(
        and(
          eq(orders.status, 'open'),
          eq(orders.paymentStatus, 'unpaid'),
          lt(orders.expiresAt, now),
        ),
      )
      .limit(limit),

  /** The order plus its items and installments (installments in sequence order). */
  findDetail: async (
    orgId: string,
    id: string,
  ): Promise<
    | { order: OrderRow; items: OrderItemRow[]; installments: OrderInstallmentRow[] }
    | undefined
  > => {
    const rows = await db.orm
      .select()
      .from(orders)
      .where(and(eq(orders.id, id), eq(orders.orgId, orgId)))
      .limit(1);
    const order = rows[0];
    if (!order) return undefined;
    const [items, installments] = await Promise.all([
      db.orm.select().from(orderItems).where(eq(orderItems.orderId, id)),
      db.orm
        .select()
        .from(orderInstallments)
        .where(eq(orderInstallments.orderId, id))
        .orderBy(asc(orderInstallments.sequence)),
    ]);
    return { order, items, installments };
  },
});

export type OrderRepository = ReturnType<typeof createOrderRepository>;
