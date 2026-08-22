import { eq } from 'drizzle-orm';
import createError from 'http-errors';
import type { DbClient } from '../../db/client.js';
import {
  memberships,
  orgRelationships,
  organizations,
  users,
} from '../../db/schema/index.js';
import { ELECBITS_ORG_SLUG, type PortalType } from '../../shared/constants/constants.js';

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

      // Auto-connect the new org as a customer of elecbits (the vendor).
      // Customer-side signups only — a vendor org shouldn't become a customer of
      // another vendor. Best-effort: skip if elecbits isn't seeded.
      if (input.portalType === 'customer') {
        const [elecbits] = await tx.orm
          .select({ id: organizations.id })
          .from(organizations)
          .where(eq(organizations.slug, ELECBITS_ORG_SLUG))
          .limit(1);
        if (elecbits && elecbits.id !== org.id) {
          await tx.orm
            .insert(orgRelationships)
            .values({ customerOrgId: org.id, vendorOrgId: elecbits.id, status: 'active' })
            .onConflictDoNothing({
              target: [orgRelationships.customerOrgId, orgRelationships.vendorOrgId],
            });
        }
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
   * The distinct portals this email holds a membership on. DISTINCT because the
   * question is about faces, not memberships: an email in ten customer orgs is one
   * 'customer' entry, so the result can never exceed the three portal types.
   *
   * Membership is the only filter: whether the account may actually sign in
   * (`is_active`, and email verification when that lands) is login's answer to
   * give, with a message the user can act on. Suppressing the portal here would
   * only leave them staring at a door that isn't drawn.
   *
   * Ordered by the enum column, which sorts in declaration order (customer, vendor,
   * platform), so the array is stable across calls.
   */
  findPortalTypesByEmail: async (email: string): Promise<PortalType[]> => {
    const rows = await db.orm
      .selectDistinct({ portalType: memberships.portalType })
      .from(memberships)
      .innerJoin(users, eq(memberships.userId, users.id))
      .where(eq(users.email, email))
      .orderBy(memberships.portalType);
    return rows.map((row) => row.portalType);
  },

  /** Mark the email verified once Cognito confirms it. */
  markEmailVerified: async (email: string): Promise<void> => {
    await db.orm
      .update(users)
      .set({ emailVerifiedAt: new Date(), updatedAt: new Date() })
      .where(eq(users.email, email));
  },
});

export type AuthRepository = ReturnType<typeof createAuthRepository>;
