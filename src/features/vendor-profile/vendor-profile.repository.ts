import { and, asc, desc, eq, exists, ilike, notInArray, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  memberships,
  organizations,
  vendorProfiles,
  vendorServiceOfferings,
} from '../../db/schema/index.js';
import type {
  VendorServiceCategory,
  VendorVerificationStage,
} from '../../shared/constants/constants.js';
import type {
  VendorProfileRow,
  VendorServiceOfferingRow,
} from '../../db/schema/vendor.js';
import type {
  CreateVendorProfileInput,
  UpdateVendorProfileInput,
  VendorServicesInput,
} from './vendor-profile.schema.js';

/**
 * The services object the API takes, flattened into the rows the table stores — one per
 * picked category. Typed rather than `Object.entries` inline, because the entries' key type
 * is what proves the category came from VENDOR_SERVICE_CATEGORIES and not from a client
 * string.
 */
const toOfferingRows = (
  vendorProfileId: string,
  services: VendorServicesInput,
): {
  vendorProfileId: string;
  serviceCategory: VendorServiceCategory;
  offeringStatus: string;
  details: Record<string, unknown>;
}[] =>
  (Object.entries(services) as [VendorServiceCategory, Record<string, unknown>][]).map(
    ([serviceCategory, details]) => ({
      vendorProfileId,
      serviceCategory,
      offeringStatus: 'active',
      details,
    }),
  );

/**
 * The profile plus the org's name, which is the vendor's name — the profile keeps no copy of
 * it, so every read joins `organizations` rather than making the caller fetch it separately.
 */
export type VendorProfileWithOrg = {
  profile: VendorProfileRow;
  orgName: string;
};

/** One review-queue row: the vendor org, and its profile's review fields when it has one. */
export type VendorReviewRow = {
  orgId: string;
  orgName: string;
  orgCreatedAt: Date;
  profileId: string | null;
  verificationStage: VendorVerificationStage | null;
  vendorVerified: boolean | null;
  platformRemark: string | null;
  verifiedAt: Date | null;
  profileUpdatedAt: Date | null;
  services: string[];
};

/** A platform decision on a submitted profile. */
export type VendorReviewDecision =
  | { kind: 'verify'; reviewerMembershipId: string }
  | { kind: 'reject'; remark: string };

/** Escape LIKE/ILIKE metacharacters so a user's `%`/`_` match literally, not as wildcards
 *  (`\` is Postgres's default ILIKE escape char). Same helper the organizations list uses. */
const likePattern = (term: string): string =>
  `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

// An org without a profile row has never sent the form, which is the `not_submitted` stage —
// so the queue's stage is the column when there is a row and that default when there is not.
const stageExpr = sql<VendorVerificationStage>`coalesce(${vendorProfiles.verificationStage}, 'not_submitted')`;

/**
 * Data access for the vendor profile — the only place `vendor_profiles` and
 * `vendor_service_offerings` are written. Org-scoped: the profile is found by the caller's
 * `orgId` (unique per org), never a client-supplied id. Reads return only ACTIVE offerings;
 * removed services are kept as `offering_status = 'inactive'`, not deleted.
 */
export const createVendorProfileRepository = (db: DbClient) => ({
  /** The org's vendor profile (unique per org) with the org's name, or undefined if it
   *  hasn't been created yet. Joined rather than fetched separately: the profile is already
   *  being looked up by `org_id`, so the org comes along that foreign key for free. */
  findByOrg: async (orgId: string): Promise<VendorProfileWithOrg | undefined> => {
    const rows = await db.orm
      .select({ profile: vendorProfiles, orgName: organizations.name })
      .from(vendorProfiles)
      .innerJoin(organizations, eq(organizations.id, vendorProfiles.orgId))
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
  }): Promise<VendorProfileWithOrg & { offerings: VendorServiceOfferingRow[] }> =>
    db.transaction(async (tx) => {
      const [profile] = await tx.orm
        .insert(vendorProfiles)
        .values({
          orgId: input.orgId,
          membershipId: input.membershipId,
          // Creating the profile IS sending it for review — the form has no draft save.
          verificationStage: 'submitted',
          basicDetails: input.common.basicDetails,
          contacts: input.common.contacts,
          commercialTerms: input.common.commercialTerms,
          compliance: input.common.compliance,
          bankDetails: input.common.bankDetails,
          documents: input.common.documents,
          notes: input.common.notes,
        })
        .returning();

      const rows = toOfferingRows(profile.id, input.services);
      const offerings = rows.length
        ? await tx.orm.insert(vendorServiceOfferings).values(rows).returning()
        : [];

      // Inside the transaction, not a round trip after it. The org is guaranteed to exist —
      // the insert above would have failed on the foreign key otherwise.
      const [org] = await tx.orm
        .select({ name: organizations.name })
        .from(organizations)
        .where(eq(organizations.id, input.orgId))
        .limit(1);

      return { profile, orgName: org.name, offerings };
    }),

  /**
   * Update the org's profile in ONE transaction. Locks the profile row (`FOR UPDATE`) so two
   * concurrent saves serialize — otherwise one save's prune could delete offerings the other
   * just upserted. Then: replace only the sections present in `common`; and, IF `services` was
   * sent, upsert each (reactivating a previously-removed category on its OWN row via the unique
   * key) and mark every active offering NOT in the new set as 'inactive' (soft delete). Every
   * save also puts the profile back to `submitted` for review. Returns `notFound` if the org has
   * no profile yet (the caller maps it to 404).
   */
  updateByOrg: async (input: {
    orgId: string;
    common: UpdateVendorProfileInput['common'];
    services: UpdateVendorProfileInput['services'];
  }): Promise<
    | (VendorProfileWithOrg & { offerings: VendorServiceOfferingRow[] })
    | { notFound: true }
  > =>
    db.transaction(async (tx) => {
      const [locked] = await tx.orm
        .select({ profile: vendorProfiles, orgName: organizations.name })
        .from(vendorProfiles)
        .innerJoin(organizations, eq(organizations.id, vendorProfiles.orgId))
        .where(eq(vendorProfiles.orgId, input.orgId))
        .limit(1)
        // `of` matters: a bare FOR UPDATE would lock the joined organizations row too, so a
        // vendor saving their profile would block an unrelated rename of their own org for
        // the length of this transaction. Only the profile row needs serializing.
        .for('update', { of: vendorProfiles });
      if (!locked) return { notFound: true };

      const now = new Date();
      const { orgName } = locked;

      // Every save is a resubmission: whatever the profile was (rejected, or verified and now
      // changed), the platform has not seen these details, so it goes back to the queue and
      // stops being verified until it is reviewed again. The remark stays for the reviewer.
      const resubmit = {
        verificationStage: 'submitted' as const,
        vendorVerified: false,
        verifiedAt: null,
        verifiedByMembershipId: null,
        updatedAt: now,
      };

      // Replace-per-section: set only the sections the client sent.
      const c = input.common ?? {};
      const [profile] = await tx.orm
        .update(vendorProfiles)
        .set({
          ...resubmit,
          ...(c.basicDetails !== undefined ? { basicDetails: c.basicDetails } : {}),
          ...(c.contacts !== undefined ? { contacts: c.contacts } : {}),
          ...(c.commercialTerms !== undefined
            ? { commercialTerms: c.commercialTerms }
            : {}),
          ...(c.compliance !== undefined ? { compliance: c.compliance } : {}),
          ...(c.bankDetails !== undefined ? { bankDetails: c.bankDetails } : {}),
          ...(c.documents !== undefined ? { documents: c.documents } : {}),
          ...(c.notes !== undefined ? { notes: c.notes } : {}),
        })
        .where(eq(vendorProfiles.id, locked.profile.id))
        .returning();

      // Sync offerings only when `services` was sent (undefined = leave them alone).
      if (input.services !== undefined) {
        const rows = toOfferingRows(profile.id, input.services);
        const keep = rows.map((r) => r.serviceCategory);

        if (rows.length) {
          await tx.orm
            .insert(vendorServiceOfferings)
            .values(rows)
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
              eq(vendorServiceOfferings.vendorProfileId, profile.id),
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
            eq(vendorServiceOfferings.vendorProfileId, profile.id),
            eq(vendorServiceOfferings.offeringStatus, 'active'),
          ),
        )
        .orderBy(asc(vendorServiceOfferings.createdAt), asc(vendorServiceOfferings.id));

      return { profile, orgName, offerings };
    }),

  // --- Platform review (cross-org; the routes are gated on a platform membership) ----------

  /**
   * A page of the review queue plus the per-stage counts for its filter tabs. The queue is
   * every VENDOR ORG — one holding a vendor-portal membership — left-joined to its profile, so
   * an org that never applied is listed as `not_submitted` rather than missing. Pending first
   * (the rows needing a decision), then most recently saved.
   *
   * The counts share the search scope but not the stage filter: they are the tabs, so each has
   * to say what it would show.
   */
  listForReview: async (opts: {
    stage?: VendorVerificationStage;
    search?: string;
    limit: number;
    offset: number;
  }): Promise<{
    rows: VendorReviewRow[];
    total: number;
    counts: Record<VendorVerificationStage, number>;
  }> => {
    const isVendorOrg = exists(
      db.orm
        .select({ one: sql`1` })
        .from(memberships)
        .where(
          and(
            eq(memberships.orgId, organizations.id),
            eq(memberships.portalType, 'vendor'),
          ),
        ),
    );
    const searchScope = opts.search
      ? ilike(organizations.name, likePattern(opts.search))
      : undefined;
    const baseScope = and(isVendorOrg, searchScope);
    const pageScope = and(
      baseScope,
      opts.stage ? sql`${stageExpr} = ${opts.stage}` : undefined,
    );

    // The active categories, as one array per row — enough to triage from the list without
    // opening every profile.
    const services = sql<string[]>`coalesce((
      select array_agg(${vendorServiceOfferings.serviceCategory} order by ${vendorServiceOfferings.createdAt})
      from ${vendorServiceOfferings}
      where ${vendorServiceOfferings.vendorProfileId} = ${vendorProfiles.id}
        and ${vendorServiceOfferings.offeringStatus} = 'active'
    ), '{}')`;

    const [rows, [{ total }], countRows] = await Promise.all([
      db.orm
        .select({
          orgId: organizations.id,
          orgName: organizations.name,
          orgCreatedAt: organizations.createdAt,
          profileId: vendorProfiles.id,
          verificationStage: vendorProfiles.verificationStage,
          vendorVerified: vendorProfiles.vendorVerified,
          platformRemark: vendorProfiles.platformRemark,
          verifiedAt: vendorProfiles.verifiedAt,
          profileUpdatedAt: vendorProfiles.updatedAt,
          services,
        })
        .from(organizations)
        .leftJoin(vendorProfiles, eq(vendorProfiles.orgId, organizations.id))
        .where(pageScope)
        .orderBy(
          sql`(${stageExpr} = 'submitted') desc`,
          sql`${vendorProfiles.updatedAt} desc nulls last`,
          // Unique tiebreaker so offset paging never skips or repeats a row.
          desc(organizations.createdAt),
          asc(organizations.id),
        )
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(organizations)
        .leftJoin(vendorProfiles, eq(vendorProfiles.orgId, organizations.id))
        .where(pageScope),
      db.orm
        .select({ stage: stageExpr, count: sql<number>`count(*)::int` })
        .from(organizations)
        .leftJoin(vendorProfiles, eq(vendorProfiles.orgId, organizations.id))
        .where(baseScope)
        .groupBy(stageExpr),
    ]);

    const counts: Record<VendorVerificationStage, number> = {
      not_submitted: 0,
      submitted: 0,
      verified: 0,
      rejected: 0,
    };
    for (const { stage, count } of countRows) counts[stage] = count;

    return { rows, total, counts };
  },

  /**
   * Apply a platform decision to the org's profile in ONE transaction. The row is locked and
   * its stage re-checked under the lock, so two reviewers deciding at once cannot both succeed,
   * and a decision never lands on a profile that is no longer waiting for one. `vendorVerified`
   * and the verified-by/at pair are written with the stage so they can never disagree.
   * Returns `notFound` (no profile) or `notPending` (the stage isn't `submitted`).
   */
  decide: async (input: {
    orgId: string;
    decision: VendorReviewDecision;
  }): Promise<
    | (VendorProfileWithOrg & { offerings: VendorServiceOfferingRow[] })
    | { notFound: true }
    | { notPending: VendorVerificationStage }
  > =>
    db.transaction(async (tx) => {
      const [locked] = await tx.orm
        .select({ profile: vendorProfiles, orgName: organizations.name })
        .from(vendorProfiles)
        .innerJoin(organizations, eq(organizations.id, vendorProfiles.orgId))
        .where(eq(vendorProfiles.orgId, input.orgId))
        .limit(1)
        .for('update', { of: vendorProfiles });
      if (!locked) return { notFound: true };
      if (locked.profile.verificationStage !== 'submitted') {
        return { notPending: locked.profile.verificationStage };
      }

      const now = new Date();
      const { decision } = input;
      const [profile] = await tx.orm
        .update(vendorProfiles)
        .set(
          decision.kind === 'verify'
            ? {
                verificationStage: 'verified',
                vendorVerified: true,
                verifiedAt: now,
                verifiedByMembershipId: decision.reviewerMembershipId,
                platformRemark: null,
                updatedAt: now,
              }
            : {
                verificationStage: 'rejected',
                vendorVerified: false,
                verifiedAt: null,
                verifiedByMembershipId: null,
                platformRemark: decision.remark,
                updatedAt: now,
              },
        )
        .where(eq(vendorProfiles.id, locked.profile.id))
        .returning();

      const offerings = await tx.orm
        .select()
        .from(vendorServiceOfferings)
        .where(
          and(
            eq(vendorServiceOfferings.vendorProfileId, profile.id),
            eq(vendorServiceOfferings.offeringStatus, 'active'),
          ),
        )
        .orderBy(asc(vendorServiceOfferings.createdAt), asc(vendorServiceOfferings.id));

      return { profile, orgName: locked.orgName, offerings };
    }),
});

export type VendorProfileRepository = ReturnType<typeof createVendorProfileRepository>;
