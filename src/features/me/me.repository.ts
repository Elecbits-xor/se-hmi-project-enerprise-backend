import { and, eq } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  memberships,
  organizations,
  users,
  vendorProfiles,
} from '../../db/schema/index.js';
import { isOwnerRole } from '../../shared/constants/constants.js';
import type { PortalType } from '../../shared/constants/constants.js';
import type { MembershipSummary } from './me.types.js';

/**
 * Data access for the `/me` endpoint — the user row and the orgs they belong to.
 * The only place these queries are built (functions + DI via the DbClient).
 */
export type UserRow = typeof users.$inferSelect;

export const createMeRepository = (db: DbClient) => ({
  findUserById: async (id: string): Promise<UserRow | undefined> => {
    const rows = await db.orm.select().from(users).where(eq(users.id, id)).limit(1);
    return rows[0];
  },

  /** Update the caller's editable profile fields (just full name today; extend `values`
   *  as more editable fields are added). */
  updateProfile: async (
    id: string,
    values: { fullName: string },
  ): Promise<UserRow | undefined> => {
    const [row] = await db.orm
      .update(users)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(users.id, id))
      .returning();
    return row;
  },

  /**
   * The user's memberships **on one portal**, joined to their organization for
   * name/slug. Scoped by portal because a user's faces are independent: the org
   * they sell through is not the caller's business when they're asking through the
   * customer front door. An empty result is meaningful — it means the caller has
   * no access on this portal at all, which is how the client knows to stop.
   *
   * Ordered by name so the list renders the same way on every call.
   */
  findMemberships: async (
    userId: string,
    portalType: PortalType,
  ): Promise<MembershipSummary[]> => {
    const rows = await db.orm
      .select({
        orgId: memberships.orgId,
        portalType: memberships.portalType,
        role: memberships.role,
        orgName: organizations.name,
        adminPortalEnabled: organizations.adminPortalEnabled,
        vendorVerified: vendorProfiles.vendorVerified,
      })
      .from(memberships)
      .innerJoin(organizations, eq(memberships.orgId, organizations.id))
      // Left, not inner: a vendor org has no profile row until someone starts filling it in,
      // and that org must still appear in the list as unverified rather than disappear from
      // it — vanishing would look like lost access instead of unfinished onboarding.
      //
      // The portal predicate sits in the join, not the mapping below, so a customer-face row
      // never carries its org's vendor KYC even inside this function. A two-faced org has one
      // `vendor_profiles` row that both faces would otherwise match.
      .leftJoin(
        vendorProfiles,
        and(
          eq(vendorProfiles.orgId, memberships.orgId),
          eq(memberships.portalType, 'vendor'),
        ),
      )
      .where(and(eq(memberships.userId, userId), eq(memberships.portalType, portalType)))
      .orderBy(organizations.name);

    // KYC gating applies only to the vendor face — the client keeps an unverified vendor on
    // onboarding. Every row here shares the route's portal, so the flag is set once for
    // vendor and left absent otherwise. Null means no profile yet, which is not verified.
    return rows.map(({ vendorVerified, ...membership }) =>
      portalType === 'vendor'
        ? { ...membership, kycVerified: vendorVerified ?? false }
        : membership,
    );
  },
  /**
   * The orgs this user may ADMINISTER: their own orgs that have the admin portal switched on.
   *
   * Its own query rather than a branch inside `findMemberships`, because the predicate is not a
   * face at all — it is the org's `admin_portal_enabled` flag, and the caller's membership is
   * only what proves they belong. A two-faced org matches once per face the caller holds, so
   * the rows are collapsed to one per org here: the admin console lists organizations, not
   * seats. Owner wins when they own either face, rather than whichever row came back first.
   */
  findAdminOrgs: async (userId: string): Promise<MembershipSummary[]> => {
    const rows = await db.orm
      .select({
        orgId: memberships.orgId,
        portalType: memberships.portalType,
        role: memberships.role,
        orgName: organizations.name,
        adminPortalEnabled: organizations.adminPortalEnabled,
      })
      .from(memberships)
      .innerJoin(organizations, eq(memberships.orgId, organizations.id))
      .where(
        and(eq(memberships.userId, userId), eq(organizations.adminPortalEnabled, true)),
      )
      .orderBy(organizations.name);

    const byOrg = new Map<string, MembershipSummary>();
    for (const row of rows) {
      const seen = byOrg.get(row.orgId);
      if (!seen || (isOwnerRole(row.role) && !isOwnerRole(seen.role)))
        byOrg.set(row.orgId, row);
    }
    return [...byOrg.values()];
  },
});

export type MeRepository = ReturnType<typeof createMeRepository>;
