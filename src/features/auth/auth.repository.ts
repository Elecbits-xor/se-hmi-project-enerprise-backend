import { and, eq } from 'drizzle-orm';
import createError from 'http-errors';
import type { DbClient } from '../../db/client.js';
import { memberships, organizations, users } from '../../db/schema/index.js';
import type { PortalType, SignInPortal } from '../../shared/constants/constants.js';
import { connectDefaultVendor } from '../relationships/relationships.repository.js';

/**
 * Auth data access — the only place the auth module touches the database, and
 * always through the injected DbClient.
 *
 * Factory function: pass the request-scoped DbClient in; the returned object
 * closes over it. `AuthRepository` is the inferred shape of that object.
 */
export type UserRow = typeof users.$inferSelect;
export type OrgRow = typeof organizations.$inferSelect;
export type MembershipRow = typeof memberships.$inferSelect;
export type EmailMembershipRow = {
  orgId: string;
  orgName: string;
  orgSlug: string;
  adminPortalEnabled: boolean;
  portalType: PortalType;
  role: string;
};

export const createAuthRepository = (db: DbClient) => ({
  /** Look up an organization by its slug (the unique, normalized name). */
  findOrgBySlug: async (slug: string): Promise<OrgRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(organizations)
      .where(eq(organizations.slug, slug))
      .limit(1);
    return rows[0];
  },

  /**
   * Provision a brand-new signup atomically: create the organization, mirror the
   * Cognito identity into `users`, and make the signer the `owner` of that org on
   * the portal they signed up through. All the writes run in one transaction, so
   * any failure rolls them all back.
   *
   * The org slug is unique — a clash means the name is already taken, so we throw
   * 409. (The service also checks up front; this guards the rare concurrent race.)
   */
  provisionSignup: async (input: {
    email: string;
    cognitoSub: string;
    fullName?: string;
    orgName: string;
    orgSlug: string;
    portalType: PortalType;
  }): Promise<{ user: UserRow; org: OrgRow; membership: MembershipRow }> =>
    db.transaction(async (tx) => {
      const [org] = await tx.orm
        .insert(organizations)
        .values({ name: input.orgName, slug: input.orgSlug })
        .onConflictDoNothing({ target: organizations.slug })
        .returning();
      if (!org) {
        throw createError(409, 'An organization with this name already exists', {
          code: 'ORG_EXISTS',
        });
      }

      // Mirror the Cognito identity; idempotent on email so a re-link is safe.
      const [user] = await tx.orm
        .insert(users)
        .values({
          email: input.email,
          cognitoSub: input.cognitoSub,
          fullName: input.fullName,
        })
        .onConflictDoUpdate({
          target: users.email,
          set: { cognitoSub: input.cognitoSub, updatedAt: new Date() },
        })
        .returning();

      // First member of a brand-new org is the owner of the face they created.
      const [membership] = await tx.orm
        .insert(memberships)
        .values({
          userId: user.id,
          orgId: org.id,
          portalType: input.portalType,
          role: 'owner',
        })
        .returning();

      // A new CUSTOMER face gets elecbits as its default vendor (skipped for vendor signups —
      // a vendor org shouldn't become a customer of another vendor). Shared with createOrg /
      // enableFace so the invariant holds however a customer face is created.
      if (input.portalType === 'customer') {
        await connectDefaultVendor(tx, org.id);
      }

      return { user, org, membership };
    }),

  /** Resolve a user's Cognito `sub` (the pool's username) from their email. */
  findCognitoSubByEmail: async (email: string): Promise<string | undefined> => {
    const rows = await db.orm
      .select({ cognitoSub: users.cognitoSub })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);
    return rows[0]?.cognitoSub ?? undefined;
  },

  /**
   * The distinct portals this email can sign in through. DISTINCT because the question is
   * about doors, not memberships: an email in ten customer orgs is one 'customer' entry.
   * Login's portal gate; the email lookup derives the same set from `findMembershipsByEmail`
   * instead of asking twice.
   *
   * `admin` is the one door NOT read off a membership face. There is no admin membership: an
   * org switches the portal on with `organizations.admin_portal_enabled`, and everyone who
   * already belongs to that org — through whichever face — may use it. So it is derived here
   * rather than selected, and it is the reason this returns a list the caller must not assume
   * mirrors `memberships.portal_type`.
   *
   * Ordered by the enum column, which sorts in declaration order, so the array is stable
   * across calls; the derived entry is appended last.
   */
  findPortalTypesByEmail: async (email: string): Promise<SignInPortal[]> => {
    const rows = await db.orm
      .selectDistinct({ portalType: memberships.portalType })
      .from(memberships)
      .innerJoin(users, eq(memberships.userId, users.id))
      .where(eq(users.email, email))
      .orderBy(memberships.portalType);

    const portals: SignInPortal[] = rows.map((row) => row.portalType);

    const [adminOrg] = await db.orm
      .select({ orgId: memberships.orgId })
      .from(memberships)
      .innerJoin(users, eq(memberships.userId, users.id))
      .innerJoin(organizations, eq(organizations.id, memberships.orgId))
      .where(and(eq(users.email, email), eq(organizations.adminPortalEnabled, true)))
      .limit(1);

    return adminOrg ? [...portals, 'admin'] : portals;
  },

  /**
   * Every membership this email holds, one row per (org, portal), with the org it
   * belongs to. Owned and added memberships are the same table, so both come back
   * here and `role` tells them apart.
   *
   * Membership is the only filter: whether the account may actually sign in
   * (`is_active`, and email verification when that lands) is login's answer to
   * give, with a message the user can act on. Suppressing the portal here would
   * only leave them staring at a door that isn't drawn.
   *
   * Ordered by org name (id breaks ties between same-named orgs), then the enum
   * column, which sorts in declaration order (customer, vendor, platform), so the
   * grouped response is stable across calls.
   */
  findMembershipsByEmail: async (email: string): Promise<EmailMembershipRow[]> =>
    db.orm
      .select({
        orgId: organizations.id,
        orgName: organizations.name,
        orgSlug: organizations.slug,
        adminPortalEnabled: organizations.adminPortalEnabled,
        portalType: memberships.portalType,
        role: memberships.role,
      })
      .from(memberships)
      .innerJoin(users, eq(memberships.userId, users.id))
      .innerJoin(organizations, eq(memberships.orgId, organizations.id))
      .where(eq(users.email, email))
      .orderBy(organizations.name, organizations.id, memberships.portalType),

  /** Mark the email verified once Cognito confirms it. */
  markEmailVerified: async (email: string): Promise<void> => {
    await db.orm
      .update(users)
      .set({ emailVerifiedAt: new Date(), updatedAt: new Date() })
      .where(eq(users.email, email));
  },
});

export type AuthRepository = ReturnType<typeof createAuthRepository>;
