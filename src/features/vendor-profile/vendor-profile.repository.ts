import { and, asc, eq, notInArray, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { vendorProfiles, vendorServiceOfferings } from '../../db/schema/index.js';
import type {
  VendorProfileRow,
  VendorServiceOfferingRow,
} from '../../db/schema/vendor.js';
import type {
  CreateVendorProfileInput,
  UpdateVendorProfileInput,
} from './vendor-profile.schema.js';

/**
 * Data access for the vendor profile — the only place `vendor_profiles` and
 * `vendor_service_offerings` are written. Org-scoped: the profile is found by the caller's
 * `orgId` (unique per org), never a client-supplied id. Reads return only ACTIVE offerings;
 * removed services are kept as `offering_status = 'inactive'`, not deleted.
 */
export const createVendorProfileRepository = (db: DbClient) => ({
  /** The org's vendor profile (unique per org), or undefined if it hasn't been created yet. */
  findByOrg: async (orgId: string): Promise<VendorProfileRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(vendorProfiles)
      .where(eq(vendorProfiles.orgId, orgId))
      .limit(1);
    return rows[0];
  },

  /** The profile's active service offerings, oldest first (stable order for the response). */
  listActiveOfferings: async (
    vendorProfileId: string,
  ): Promise<VendorServiceOfferingRow[]> =>
    db.orm
      .select()
      .from(vendorServiceOfferings)
      .where(
        and(
          eq(vendorServiceOfferings.vendorProfileId, vendorProfileId),
          eq(vendorServiceOfferings.offeringStatus, 'active'),
        ),
      )
      .orderBy(asc(vendorServiceOfferings.createdAt), asc(vendorServiceOfferings.id)),

  /**
   * Create the profile and its offerings in ONE transaction — if any offering insert fails the
   * whole thing rolls back, so there's never a half-created profile. The `org_id` unique index
   * is the backstop against a concurrent double-create (surfaces as pg 23505, mapped to 409).
   */
  createWithOfferings: async (input: {
    orgId: string;
    membershipId: string;
    common: CreateVendorProfileInput['common'];
    services: CreateVendorProfileInput['services'];
  }): Promise<{ profile: VendorProfileRow; offerings: VendorServiceOfferingRow[] }> =>
    db.transaction(async (tx) => {
      const [profile] = await tx.orm
        .insert(vendorProfiles)
        .values({
          orgId: input.orgId,
          membershipId: input.membershipId,
          basicDetails: input.common.basicDetails,
          contacts: input.common.contacts,
          commercialTerms: input.common.commercialTerms,
          compliance: input.common.compliance,
          documents: input.common.documents,
          notes: input.common.notes,
        })
        .returning();

      const offerings = input.services.length
        ? await tx.orm
            .insert(vendorServiceOfferings)
            .values(
              input.services.map((s) => ({
                vendorProfileId: profile.id,
                serviceCategory: s.serviceCategory,
                offeringStatus: 'active',
                details: s.details,
              })),
            )
            .returning()
        : [];

      return { profile, offerings };
    }),

  /**
   * Update the org's profile in ONE transaction. Locks the profile row (`FOR UPDATE`) so two
   * concurrent saves serialize — otherwise one save's prune could delete offerings the other
   * just upserted. Then: replace only the sections present in `common`; and, IF `services` was
   * sent, upsert each (reactivating a previously-removed category on its OWN row via the unique
   * key) and mark every active offering NOT in the new set as 'inactive' (soft delete). Returns
   * `notFound` if the org has no profile yet (the caller maps it to 404).
   */
  updateByOrg: async (input: {
    orgId: string;
    common: UpdateVendorProfileInput['common'];
    services: UpdateVendorProfileInput['services'];
  }): Promise<
    | { profile: VendorProfileRow; offerings: VendorServiceOfferingRow[] }
    | { notFound: true }
  > =>
    db.transaction(async (tx) => {
      const [locked] = await tx.orm
        .select()
        .from(vendorProfiles)
        .where(eq(vendorProfiles.orgId, input.orgId))
        .limit(1)
        .for('update');
      if (!locked) return { notFound: true };

      const now = new Date();
      let profile = locked;

      // Replace-per-section: set only the sections the client sent.
      if (input.common) {
        const c = input.common;
        const [row] = await tx.orm
          .update(vendorProfiles)
          .set({
            ...(c.basicDetails !== undefined ? { basicDetails: c.basicDetails } : {}),
            ...(c.contacts !== undefined ? { contacts: c.contacts } : {}),
            ...(c.commercialTerms !== undefined
              ? { commercialTerms: c.commercialTerms }
              : {}),
            ...(c.compliance !== undefined ? { compliance: c.compliance } : {}),
            ...(c.documents !== undefined ? { documents: c.documents } : {}),
            ...(c.notes !== undefined ? { notes: c.notes } : {}),
            updatedAt: now,
          })
          .where(eq(vendorProfiles.id, locked.id))
          .returning();
        profile = row;
      }

      // Sync offerings only when `services` was sent (undefined = leave them alone).
      if (input.services !== undefined) {
        const keep = input.services.map((s) => s.serviceCategory);

        if (input.services.length) {
          await tx.orm
            .insert(vendorServiceOfferings)
            .values(
              input.services.map((s) => ({
                vendorProfileId: locked.id,
                serviceCategory: s.serviceCategory,
                offeringStatus: 'active',
                details: s.details,
              })),
            )
            .onConflictDoUpdate({
              target: [
                vendorServiceOfferings.vendorProfileId,
                vendorServiceOfferings.serviceCategory,
              ],
              // On conflict the row exists (maybe inactive) — reactivate it and take the
              // incoming details for THIS row via `excluded` (the value we tried to insert).
              set: {
                offeringStatus: 'active',
                details: sql`excluded.details`,
                updatedAt: now,
              },
            });
        }

        // Soft-delete: mark active offerings NOT in the new set as inactive.
        await tx.orm
          .update(vendorServiceOfferings)
          .set({ offeringStatus: 'inactive', updatedAt: now })
          .where(
            and(
              eq(vendorServiceOfferings.vendorProfileId, locked.id),
              eq(vendorServiceOfferings.offeringStatus, 'active'),
              ...(keep.length
                ? [notInArray(vendorServiceOfferings.serviceCategory, keep)]
                : []),
            ),
          );
      }

      const offerings = await tx.orm
        .select()
        .from(vendorServiceOfferings)
        .where(
          and(
            eq(vendorServiceOfferings.vendorProfileId, locked.id),
            eq(vendorServiceOfferings.offeringStatus, 'active'),
          ),
        )
        .orderBy(asc(vendorServiceOfferings.createdAt), asc(vendorServiceOfferings.id));

      return { profile, offerings };
    }),
});

export type VendorProfileRepository = ReturnType<typeof createVendorProfileRepository>;
