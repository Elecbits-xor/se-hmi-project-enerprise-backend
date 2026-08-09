import { and, asc, eq } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  addresses,
  billingProfiles,
  type AddressRow,
  type BillingProfileRow,
} from '../../db/schema/index.js';
import type {
  CreateAddressInput,
  CreateBillingProfileInput,
  UpdateAddressInput,
  UpdateBillingProfileInput,
} from './billing.schema.js';

/**
 * The only place billing_profiles and addresses are written or read. Org-scoped throughout
 * (tenant isolation). Setting a record as the default clears the org's previous default in
 * the same transaction, so the partial unique indexes (one default per org / per (org,type))
 * are never violated by a race. Also serves the checkout's read side (findBillingProfile /
 * findShippingAddress) so these tables have a single data-access owner.
 */
export const createBillingRepository = (db: DbClient) => ({
  // --- Billing profiles -----------------------------------------------------

  createBillingProfile: async (
    orgId: string,
    input: CreateBillingProfileInput,
  ): Promise<BillingProfileRow> => {
    // A new profile is never the default (that's promoted via update), so no default to
    // clear here — a plain insert.
    const [row] = await db.orm
      .insert(billingProfiles)
      .values({ ...input, orgId })
      .returning();
    return row;
  },

  listBillingProfiles: async (orgId: string): Promise<BillingProfileRow[]> =>
    db.orm
      .select()
      .from(billingProfiles)
      .where(eq(billingProfiles.orgId, orgId))
      .orderBy(asc(billingProfiles.createdAt)),

  findBillingProfile: async (
    orgId: string,
    id: string,
  ): Promise<BillingProfileRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(billingProfiles)
      .where(and(eq(billingProfiles.id, id), eq(billingProfiles.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  updateBillingProfile: async (
    orgId: string,
    id: string,
    patch: UpdateBillingProfileInput,
  ): Promise<BillingProfileRow | undefined> =>
    db.transaction(async (tx) => {
      if (patch.isDefault) {
        await tx.orm
          .update(billingProfiles)
          .set({ isDefault: false })
          .where(
            and(eq(billingProfiles.orgId, orgId), eq(billingProfiles.isDefault, true)),
          );
      }
      const [row] = await tx.orm
        .update(billingProfiles)
        .set({ ...patch, updatedAt: new Date() })
        .where(and(eq(billingProfiles.id, id), eq(billingProfiles.orgId, orgId)))
        .returning();
      return row;
    }),

  deleteBillingProfile: async (orgId: string, id: string): Promise<boolean> => {
    const rows = await db.orm
      .delete(billingProfiles)
      .where(and(eq(billingProfiles.id, id), eq(billingProfiles.orgId, orgId)))
      .returning({ id: billingProfiles.id });
    return rows.length > 0;
  },

  // --- Shipping addresses ---------------------------------------------------

  createAddress: async (
    orgId: string,
    input: CreateAddressInput,
  ): Promise<AddressRow> => {
    // Not default on create (promoted via update) — plain insert, type is always shipping.
    const [row] = await db.orm
      .insert(addresses)
      .values({ ...input, orgId, type: 'shipping' })
      .returning();
    return row;
  },

  listAddresses: async (orgId: string): Promise<AddressRow[]> =>
    db.orm
      .select()
      .from(addresses)
      .where(and(eq(addresses.orgId, orgId), eq(addresses.type, 'shipping')))
      .orderBy(asc(addresses.createdAt)),

  findShippingAddress: async (
    orgId: string,
    id: string,
  ): Promise<AddressRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(addresses)
      .where(and(eq(addresses.id, id), eq(addresses.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  updateAddress: async (
    orgId: string,
    id: string,
    patch: UpdateAddressInput,
  ): Promise<AddressRow | undefined> =>
    db.transaction(async (tx) => {
      if (patch.isDefault) {
        await tx.orm
          .update(addresses)
          .set({ isDefault: false })
          .where(
            and(
              eq(addresses.orgId, orgId),
              eq(addresses.type, 'shipping'),
              eq(addresses.isDefault, true),
            ),
          );
      }
      const [row] = await tx.orm
        .update(addresses)
        .set({ ...patch, updatedAt: new Date() })
        .where(and(eq(addresses.id, id), eq(addresses.orgId, orgId)))
        .returning();
      return row;
    }),

  deleteAddress: async (orgId: string, id: string): Promise<boolean> => {
    const rows = await db.orm
      .delete(addresses)
      .where(and(eq(addresses.id, id), eq(addresses.orgId, orgId)))
      .returning({ id: addresses.id });
    return rows.length > 0;
  },
});

export type BillingRepository = ReturnType<typeof createBillingRepository>;
