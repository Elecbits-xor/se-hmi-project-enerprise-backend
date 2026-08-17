import { and, desc, eq, ilike, inArray, ne, or, sql } from 'drizzle-orm';
import createError from 'http-errors';
import type { DbClient } from '../../db/client.js';
import {
  memberships,
  organizations,
  orgInvites,
  orgRelationships,
  users,
  type OrgInviteRow,
} from '../../db/schema/index.js';
import {
  ELECBITS_ORG_SLUG,
  type InvitationStatus,
  type ListableRelationshipStatus,
  type RelationshipStatus,
} from '../../shared/constants/constants.js';
import type { VendorCandidate } from './relationships.schema.js';

type RelationshipRow = typeof orgRelationships.$inferSelect;

/**
 * Data access for customer<->vendor relationships. Org-scoped: every query is bounded by the
 * caller's org id (tenant isolation). The customer side reads org_relationships where it is
 * the customer, joined to the vendor org for name/slug. The only place these rows are read.
 */

// The joined shape the vendor list returns (relationship state + the vendor org).
export type VendorRelationshipRow = {
  relationshipId: string;
  status: RelationshipStatus;
  vendorId: string;
  vendorName: string;
  vendorSlug: string;
  createdAt: Date;
  updatedAt: Date;
};

/** Escape LIKE/ILIKE metacharacters so a user's `%`/`_` match literally, not as wildcards
 *  (`\` is Postgres's default ILIKE escape char). Same helper the org/projects lists use. */
const likePattern = (term: string): string =>
  `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

export const createRelationshipsRepository = (db: DbClient) => ({
  /**
   * A page of the customer's vendors, plus the total matching the filter so the caller can
   * build the page envelope without a second round of its own. With no `status` it lists
   * every current vendor (all but 'removed'); a `status` narrows to that state. `search`
   * matches the vendor org's name OR slug (case-insensitive), applied to page and count
   * alike so `total` reflects the filter. Ordered newest-added first (relationship
   * created_at, id as the unique tiebreaker so offset paging can't skip or duplicate rows).
   */
  listVendors: async (opts: {
    customerOrgId: string;
    search?: string;
    // Never 'removed': removed vendors are soft-deleted and unlistable (see the query enum).
    status?: ListableRelationshipStatus;
    limit: number;
    offset: number;
  }): Promise<{ rows: VendorRelationshipRow[]; total: number }> => {
    const scope = and(
      eq(orgRelationships.customerOrgId, opts.customerOrgId),
      opts.status
        ? eq(orgRelationships.status, opts.status)
        : ne(orgRelationships.status, 'removed'),
      opts.search
        ? or(
            ilike(organizations.name, likePattern(opts.search)),
            ilike(organizations.slug, likePattern(opts.search)),
          )
        : undefined,
    );
    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select({
          relationshipId: orgRelationships.id,
          status: orgRelationships.status,
          vendorId: organizations.id,
          vendorName: organizations.name,
          vendorSlug: organizations.slug,
          createdAt: orgRelationships.createdAt,
          updatedAt: orgRelationships.updatedAt,
        })
        .from(orgRelationships)
        .innerJoin(organizations, eq(orgRelationships.vendorOrgId, organizations.id))
        .where(scope)
        // Newest-added first; id as the unique tiebreaker so offset paging can't skip or
        // duplicate rows when two relationships share a created_at.
        .orderBy(desc(orgRelationships.createdAt), desc(orgRelationships.id))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(orgRelationships)
        .innerJoin(organizations, eq(orgRelationships.vendorOrgId, organizations.id))
        .where(scope),
    ]);
    return { rows, total };
  },

  /**
   * The vendor orgs an email belongs to — the candidates for "add this vendor". Resolves the
   * email to its user, then that user's vendor-portal memberships, then the orgs. Distinct,
   * so a user who is both owner and member of the same org appears once. Excludes the caller's
   * OWN org, so it can never appear as a candidate (you can't add yourself as a vendor). Empty
   * = the email has no vendor account (new user, or a customer-only account) → the invite path.
   */
  findVendorOrgsByEmail: async (
    email: string,
    customerOrgId: string,
  ): Promise<VendorCandidate[]> =>
    db.orm
      .selectDistinct({
        orgId: organizations.id,
        name: organizations.name,
        slug: organizations.slug,
      })
      .from(memberships)
      .innerJoin(users, eq(memberships.userId, users.id))
      .innerJoin(organizations, eq(memberships.orgId, organizations.id))
      .where(
        and(
          eq(users.email, email),
          eq(memberships.portalType, 'vendor'),
          ne(organizations.id, customerOrgId),
        ),
      ),

  /** The existing link (if any) between this customer and vendor — the guard reads its status. */
  findRelationship: async (
    customerOrgId: string,
    vendorOrgId: string,
  ): Promise<{ id: string; status: RelationshipStatus } | undefined> => {
    const [row] = await db.orm
      .select({ id: orgRelationships.id, status: orgRelationships.status })
      .from(orgRelationships)
      .where(
        and(
          eq(orgRelationships.customerOrgId, customerOrgId),
          eq(orgRelationships.vendorOrgId, vendorOrgId),
        ),
      )
      .limit(1);
    return row;
  },

  /** Create a fresh pending link to an existing vendor org. */
  insertPendingRelationship: async (
    customerOrgId: string,
    vendorOrgId: string,
    services: string[],
  ): Promise<RelationshipRow> => {
    const [row] = await db.orm
      .insert(orgRelationships)
      .values({ customerOrgId, vendorOrgId, status: 'pending', services })
      .returning();
    return row;
  },

  /**
   * Re-open a previously removed/rejected link: back to pending with the new services. The
   * status is part of the WHERE, so the update is atomic — if a concurrent request already
   * flipped the row to a live status between the caller's read and this write, it matches no
   * row and returns undefined, which the caller treats as "already added" (the race lost).
   */
  reactivatePendingRelationship: async (
    id: string,
    services: string[],
  ): Promise<RelationshipRow | undefined> => {
    const [row] = await db.orm
      .update(orgRelationships)
      .set({ status: 'pending', services, updatedAt: new Date() })
      .where(
        and(
          eq(orgRelationships.id, id),
          inArray(orgRelationships.status, ['removed', 'rejected']),
        ),
      )
      .returning();
    return row;
  },

  /**
   * Soft-delete a vendor link: set it to 'removed' (the row stays, so history survives and a
   * later re-add reactivates it). Race-safe — reads + locks the relationship, and only a
   * not-already-removed row is changed. Scoped by customerOrgId so a caller only removes its
   * own vendors. Returns the vendor org too, so the response is a full vendor row.
   */
  removeVendor: async (customerOrgId: string, id: string): Promise<RemoveVendorOutcome> =>
    db.transaction(async (tx) => {
      const [rel] = await tx.orm
        .select({
          status: orgRelationships.status,
          vendorOrgId: orgRelationships.vendorOrgId,
        })
        .from(orgRelationships)
        .where(
          and(
            eq(orgRelationships.id, id),
            eq(orgRelationships.customerOrgId, customerOrgId),
          ),
        )
        .limit(1)
        .for('update');
      if (!rel) return { reason: 'not_found' };
      if (rel.status === 'removed') return { reason: 'already_removed' };
      const [vendor] = await tx.orm
        .select({
          orgId: organizations.id,
          name: organizations.name,
          slug: organizations.slug,
        })
        .from(organizations)
        .where(eq(organizations.id, rel.vendorOrgId))
        .limit(1);
      // Elecbits is auto-connected to every org as its default vendor — it can't be removed.
      if (vendor.slug === ELECBITS_ORG_SLUG) return { reason: 'protected' };
      const [updated] = await tx.orm
        .update(orgRelationships)
        .set({ status: 'removed', updatedAt: new Date() })
        .where(eq(orgRelationships.id, id))
        .returning();
      return { ok: true, vendor, rel: updated };
    }),

  /** An onboarding invite by its token hash — the invitee's side (preview/accept). */
  findInviteByTokenHash: async (tokenHash: string): Promise<OrgInviteRow | undefined> => {
    const [row] = await db.orm
      .select()
      .from(orgInvites)
      .where(eq(orgInvites.tokenHash, tokenHash))
      .limit(1);
    return row;
  },

  /** The user id for an email, or undefined — powers the preview's `userExists` (signup vs
   *  login+accept). */
  findUserIdByEmail: async (email: string): Promise<string | undefined> => {
    const [row] = await db.orm
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);
    return row?.id;
  },

  /** Whether an org slug is taken — the upfront check before creating an invited vendor's org
   *  (so a name clash 409s before we register a Cognito user). */
  findOrgBySlug: async (slug: string): Promise<{ id: string } | undefined> => {
    const [row] = await db.orm
      .select({ id: organizations.id })
      .from(organizations)
      .where(eq(organizations.slug, slug))
      .limit(1);
    return row;
  },

  /**
   * Onboard an invited vendor from an org_invite, atomically: create their vendor org + owner
   * membership (mirrors auth.provisionSignup, minus the elecbits auto-connect — a vendor isn't
   * a customer), consume the invite (guarded on `pending` so a concurrent onboard can't reuse
   * it), and create the relationship at `pending_approval` (onboarding IS the vendor's
   * acceptance, so it skips `pending`). The customer is the inviter; services carry over.
   */
  onboardVendorFromInvite: async (input: {
    inviteId: string;
    inviterOrgId: string;
    services: string[];
    email: string;
    cognitoSub: string;
    fullName: string;
    orgName: string;
    orgSlug: string;
  }): Promise<{ orgId: string; relationshipId: string }> =>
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

      await tx.orm.insert(memberships).values({
        userId: user.id,
        orgId: org.id,
        portalType: 'vendor',
        role: 'owner',
      });

      // Consume the invite — only if still pending, so a double-onboard can't reuse it.
      const [consumed] = await tx.orm
        .update(orgInvites)
        .set({
          status: 'accepted',
          acceptedOrgId: org.id,
          acceptedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(and(eq(orgInvites.id, input.inviteId), eq(orgInvites.status, 'pending')))
        .returning({ id: orgInvites.id });
      if (!consumed) {
        throw createError(409, 'This invite has already been used', {
          code: 'INVITE_ALREADY_USED',
        });
      }

      const [rel] = await tx.orm
        .insert(orgRelationships)
        .values({
          customerOrgId: input.inviterOrgId,
          vendorOrgId: org.id,
          status: 'pending_approval',
          services: input.services,
        })
        .returning({ id: orgRelationships.id });

      return { orgId: org.id, relationshipId: rel.id };
    }),

  /** The full name of the person behind a membership — the invite's `invited_by`, for the
   *  preview ("Priya invited you"). Undefined if the membership is gone or the name is unset. */
  findMemberName: async (membershipId: string): Promise<string | undefined> => {
    const [row] = await db.orm
      .select({ name: users.fullName })
      .from(memberships)
      .innerJoin(users, eq(memberships.userId, users.id))
      .where(eq(memberships.id, membershipId))
      .limit(1);
    return row?.name ?? undefined;
  },

  /** The inviter org's name, for the invite email. */
  findOrgName: async (orgId: string): Promise<string | undefined> => {
    const [row] = await db.orm
      .select({ name: organizations.name })
      .from(organizations)
      .where(eq(organizations.id, orgId))
      .limit(1);
    return row?.name;
  },

  /**
   * Create a pending vendor onboarding invite, revoking any outstanding pending invite for
   * the same (inviter, email) first — the partial-unique index allows only one, and
   * re-inviting should replace, not collide. Runs in a transaction so the revoke + insert
   * are atomic.
   *
   * Retries once on a unique violation: two near-simultaneous invites for the same email can
   * both pass the revoke (neither's insert committed yet) and race the insert; the loser's
   * retry revokes the now-committed pending row, then inserts cleanly. A double-click is the
   * common trigger.
   */
  createVendorInvite: async (input: {
    inviterOrgId: string;
    email: string;
    services: string[];
    tokenHash: string;
    invitedByMembershipId: string;
    expiresAt: Date;
  }): Promise<OrgInviteRow> => {
    const run = (): Promise<OrgInviteRow> =>
      db.transaction(async (tx) => {
        await tx.orm
          .update(orgInvites)
          .set({ status: 'revoked', updatedAt: new Date() })
          .where(
            and(
              eq(orgInvites.inviterOrgId, input.inviterOrgId),
              eq(orgInvites.email, input.email),
              eq(orgInvites.inviteeRole, 'vendor'),
              eq(orgInvites.status, 'pending'),
            ),
          );
        const [row] = await tx.orm
          .insert(orgInvites)
          .values({
            inviterOrgId: input.inviterOrgId,
            inviteeRole: 'vendor',
            email: input.email,
            services: input.services,
            tokenHash: input.tokenHash,
            invitedByMembershipId: input.invitedByMembershipId,
            expiresAt: input.expiresAt,
          })
          .returning();
        return row;
      });
    try {
      return await run();
    } catch (err) {
      if ((err as { code?: string }).code === '23505') return await run();
      throw err;
    }
  },

  /**
   * A page of the customer's sent vendor invites (inviteeRole = 'vendor'), plus the total.
   * `search` matches the invitee email (case-insensitive); `status` narrows to one lifecycle
   * state. Newest-sent first (id tiebreaker for stable paging).
   */
  listSentInvites: async (opts: {
    inviterOrgId: string;
    search?: string;
    status?: InvitationStatus;
    limit: number;
    offset: number;
  }): Promise<{ rows: OrgInviteRow[]; total: number }> => {
    const scope = and(
      eq(orgInvites.inviterOrgId, opts.inviterOrgId),
      eq(orgInvites.inviteeRole, 'vendor'),
      opts.status ? eq(orgInvites.status, opts.status) : undefined,
      opts.search ? ilike(orgInvites.email, likePattern(opts.search)) : undefined,
    );
    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select()
        .from(orgInvites)
        .where(scope)
        .orderBy(desc(orgInvites.createdAt), desc(orgInvites.id))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(orgInvites)
        .where(scope),
    ]);
    return { rows, total };
  },

  /**
   * Revoke a pending vendor invite the customer owns. Race-safe: reads + locks the row, and
   * only a still-pending invite can be revoked (an already accepted/revoked one is reported
   * back rather than silently overwritten). Scoped by inviterOrgId so a caller can only
   * revoke its own invites.
   */
  revokeInvite: async (inviterOrgId: string, id: string): Promise<RevokeInviteOutcome> =>
    db.transaction(async (tx) => {
      const [row] = await tx.orm
        .select({ status: orgInvites.status })
        .from(orgInvites)
        .where(
          and(
            eq(orgInvites.id, id),
            eq(orgInvites.inviterOrgId, inviterOrgId),
            eq(orgInvites.inviteeRole, 'vendor'),
          ),
        )
        .limit(1)
        .for('update');
      if (!row) return { reason: 'not_found' };
      if (row.status !== 'pending') return { reason: 'not_pending' };
      const [updated] = await tx.orm
        .update(orgInvites)
        .set({ status: 'revoked', updatedAt: new Date() })
        .where(eq(orgInvites.id, id))
        .returning();
      return { ok: true, invite: updated };
    }),
});

// The revoked invite on success, or why it was refused (so the service picks the status).
export type RevokeInviteOutcome =
  | { ok: true; invite: OrgInviteRow }
  | { reason: 'not_found' | 'not_pending' };

// The removed link (relationship row + its vendor org) on success, or why it was refused
// ('protected' = the elecbits default vendor, which can't be removed).
export type RemoveVendorOutcome =
  | { ok: true; vendor: VendorCandidate; rel: RelationshipRow }
  | { reason: 'not_found' | 'already_removed' | 'protected' };

export type RelationshipsRepository = ReturnType<typeof createRelationshipsRepository>;
