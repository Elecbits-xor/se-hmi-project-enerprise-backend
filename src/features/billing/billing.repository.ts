import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import createError from 'http-errors';
import type { DbClient } from '../../db/client.js';
import {
  addresses,
  billingProfiles,
  type AddressRow,
  type BillingProfileRow,
} from '../../db/schema/index.js';
import type { AddressType } from '../../shared/constants/constants.js';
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

  /**
   * Delete a billing profile — but never the org's default (same rule and race-safe
   * lock as deleteAddress: promote another to default first). Reports why it refused.
   */
  deleteBillingProfile: async (orgId: string, id: string): Promise<DeleteOutcome> =>
    db.transaction(async (tx) => {
      const [row] = await tx.orm
        .select({ isDefault: billingProfiles.isDefault })
        .from(billingProfiles)
        .where(and(eq(billingProfiles.id, id), eq(billingProfiles.orgId, orgId)))
        .limit(1)
        .for('update');
      if (!row) return { reason: 'not_found' };
      if (row.isDefault) return { reason: 'is_default' };
      await tx.orm
        .delete(billingProfiles)
        .where(and(eq(billingProfiles.id, id), eq(billingProfiles.orgId, orgId)));
      return { ok: true };
    }),

  // --- Addresses (shipping + registered) ------------------------------------

  createAddress: async (
    orgId: string,
    input: CreateAddressInput,
  ): Promise<AddressRow> => {
    // Not default on create (promoted via update). `type` defaults to 'shipping' (many
    // allowed) — a plain insert. 'registered' is one-per-org, but there's no partial unique
    // index for it (the index predicate would reference the 'registered' enum value, which
    // can't apply in Drizzle's single-transaction migration run — see addresses.ts). So
    // enforce it here: a per-org advisory lock serialises registered inserts, then check +
    // insert is race-safe (concurrent creators queue on the lock, and the second sees the row).
    if (input.type === 'registered') {
      return db.transaction(async (tx) => {
        await tx.orm.execute(
          sql`select pg_advisory_xact_lock(hashtext(${`${orgId}:registered`}))`,
        );
        const [existing] = await tx.orm
          .select({ id: addresses.id })
          .from(addresses)
          .where(and(eq(addresses.orgId, orgId), eq(addresses.type, 'registered')))
          .limit(1);
        if (existing) {
          throw createError(
            409,
            'This organization already has a registered address; update the existing one instead',
            { code: 'REGISTERED_ADDRESS_EXISTS' },
          );
        }
        const [row] = await tx.orm
          .insert(addresses)
          .values({ ...input, orgId })
          .returning();
        return row;
      });
    }
    const [row] = await db.orm
      .insert(addresses)
      .values({ ...input, orgId })
      .returning();
    return row;
  },

  // The org's addresses, optionally filtered to one `type`. With no filter it returns
  // both types (ordered by type) so the client can render the shipping list and the
  // single registered address from one call; pass a type to fetch just that kind.
  listAddresses: async (orgId: string, type?: AddressType): Promise<AddressRow[]> =>
    db.orm
      .select()
      .from(addresses)
      .where(
        type
          ? and(eq(addresses.orgId, orgId), eq(addresses.type, type))
          : eq(addresses.orgId, orgId),
      )
      .orderBy(asc(addresses.type), asc(addresses.createdAt)),

  /** Any address by id (either type) — for the generic get/update/delete CRUD. */
  findAddress: async (orgId: string, id: string): Promise<AddressRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(addresses)
      .where(and(eq(addresses.id, id), eq(addresses.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  /** A SHIPPING address by id — used by checkout, which must never snapshot a
   *  registered address as the delivery destination, so the type is enforced here. */
  findShippingAddress: async (
    orgId: string,
    id: string,
  ): Promise<AddressRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(addresses)
      .where(
        and(
          eq(addresses.id, id),
          eq(addresses.orgId, orgId),
          eq(addresses.type, 'shipping'),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /**
   * An address a consignment may leave FROM, by id — the vendor's side of a PI.
   *
   * Accepts `shipping` or `registered` and refuses `facility`, which is the same rule
   * `findDefaultShipFrom` applies and for the reason stated there: a facility address records
   * where a building stands, and several of them are, so it does not say which one a consignment
   * departs from. A real dispatch origin belongs on the warehouse a consignment is picked from.
   *
   * Separate from `findShippingAddress` rather than a parameter on it: that one deliberately
   * pins the type to `shipping` so checkout can never freeze a registered address as a DELIVERY
   * destination, and widening it would take that guarantee away from the caller that needs it.
   */
  findShipFromAddress: async (
    orgId: string,
    id: string,
  ): Promise<AddressRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(addresses)
      .where(
        and(
          eq(addresses.id, id),
          eq(addresses.orgId, orgId),
          inArray(addresses.type, ['shipping', 'registered']),
        ),
      )
      .limit(1);
    return rows[0];
  },

  updateAddress: async (
    orgId: string,
    id: string,
    patch: UpdateAddressInput,
  ): Promise<AddressRow | undefined> =>
    db.transaction(async (tx) => {
      // Read + lock the target to learn its type. The default is one per (org, type),
      // so promoting this row to default must clear the previous default of the SAME
      // type — a hardcoded 'shipping' would wrongly clear the shipping default when a
      // registered address is promoted. `type` isn't editable, so the row's own type is
      // the right scope.
      const [target] = await tx.orm
        .select({ type: addresses.type })
        .from(addresses)
        .where(and(eq(addresses.id, id), eq(addresses.orgId, orgId)))
        .limit(1)
        .for('update');
      if (!target) return undefined;

      if (patch.isDefault) {
        await tx.orm
          .update(addresses)
          .set({ isDefault: false })
          .where(
            and(
              eq(addresses.orgId, orgId),
              eq(addresses.type, target.type),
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

  /**
   * Delete an address (either type) — but never the org's default. Runs in a transaction
   * that locks the row (`FOR UPDATE`) before deciding, so a concurrent PATCH that
   * flips the default can't slip a default deletion through the check. Reports why
   * it refused (missing vs default) rather than a bare boolean, so the service can
   * pick the right status/message.
   */
  deleteAddress: async (orgId: string, id: string): Promise<DeleteOutcome> =>
    db.transaction(async (tx) => {
      const [row] = await tx.orm
        .select({ isDefault: addresses.isDefault })
        .from(addresses)
        .where(and(eq(addresses.id, id), eq(addresses.orgId, orgId)))
        .limit(1)
        .for('update');
      if (!row) return { reason: 'not_found' };
      // Deleting the default would leave the org with no default shipping address
      // (the partial unique index permits zero). Force an explicit hand-off:
      // promote another address to default first, then delete this one.
      if (row.isDefault) return { reason: 'is_default' };
      await tx.orm
        .delete(addresses)
        .where(and(eq(addresses.id, id), eq(addresses.orgId, orgId)));
      return { ok: true };
    }),
});

// Why a delete was refused, so the service maps each to the right HTTP status.
// Shared by the address and billing-profile deletes (same default-protection rule).
export type DeleteOutcome = { ok: true } | { reason: 'not_found' | 'is_default' };

export type BillingRepository = ReturnType<typeof createBillingRepository>;
