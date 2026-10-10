import { and, asc, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import createError from 'http-errors';
import type { DbClient } from '../../db/client.js';
import { memberships, organizations } from '../../db/schema/index.js';
import {
  ORG_FACES,
  type PortalType,
  type RoleName,
} from '../../shared/constants/constants.js';
import { connectDefaultVendor } from '../relationships/relationships.repository.js';
import type { UpdateOrgProfileInput } from './organizations.schema.js';

/** The result of enabling a second face — the new membership, or that it already exists. */
export type EnableFaceOutcome =
  | {
      ok: true;
      membership: { membershipId: string; portalType: PortalType; role: RoleName };
    }
  | { reason: 'exists' };

/**
 * The only place the organizations table is written or read. Serves two callers: the
 * platform god-mode list (cross-tenant, behind `loadPlatformMembership`) and a customer's
 * own-org profile read/update (scoped by the caller's `orgId` from `loadMembership`).
 */
export type OrganizationRow = typeof organizations.$inferSelect;

/** Escape LIKE/ILIKE metacharacters so a user's `%`/`_` match literally, not as wildcards
 *  (`\` is Postgres's default ILIKE escape char). Same helper the projects list uses. */
const likePattern = (term: string): string =>
  `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

export const createOrganizationsRepository = (db: DbClient) => ({
  /** Whether an organization exists — the platform existence check before acting on an org
   *  named in the path (e.g. listing its projects), so a stale/mistyped id 404s cleanly. */
  findById: async (
    id: string,
  ): Promise<{ id: string; adminPortalEnabled: boolean } | undefined> => {
    const rows = await db.orm
      .select({
        id: organizations.id,
        adminPortalEnabled: organizations.adminPortalEnabled,
      })
      .from(organizations)
      .where(eq(organizations.id, id))
      .limit(1);
    return rows[0];
  },

  /**
   * Create an organization for an EXISTING user and make them its owner on the given portal —
   * the provisioning half of signup, minus the Cognito step (the account already exists). All
   * in one transaction. Customer orgs auto-connect to elecbits as their default vendor, exactly
   * as signup does, so the invariant holds however an org is created. A slug clash → 409.
   */
  createOrg: async (input: {
    userId: string;
    name: string;
    slug: string;
    portalType: PortalType;
  }): Promise<OrganizationRow> =>
    db.transaction(async (tx) => {
      const [org] = await tx.orm
        .insert(organizations)
        .values({ name: input.name, slug: input.slug })
        .onConflictDoNothing({ target: organizations.slug })
        .returning();
      if (!org) {
        throw createError(409, 'An organization with this name already exists', {
          code: 'ORG_EXISTS',
        });
      }

      await tx.orm.insert(memberships).values({
        userId: input.userId,
        orgId: org.id,
        portalType: input.portalType,
        role: 'owner',
      });

      // Customer orgs are auto-connected to elecbits (the platform vendor); vendor orgs aren't.
      // Same shared helper as signup / enableFace, so the invariant can't drift.
      if (input.portalType === 'customer') {
        await connectDefaultVendor(tx, org.id);
      }
      return org;
    }),

  /**
   * Add an OWNER membership on `portalType` for `userId` in the org — enabling a second face
   * on an org they already own (two-faced org). Race-safe via the `(user, org, portal_type)`
   * unique index: `onConflictDoNothing` returns no row when the face already exists, which the
   * caller maps to a 409. Ownership of the caller's CURRENT face is proven by the route.
   *
   * Transactional, because enabling a CUSTOMER face also auto-connects elecbits (its default
   * vendor) — the face and its default vendor must appear together or not at all, exactly like
   * signup / createOrg. Only runs the connect when the face is newly created (not on the
   * already-exists path).
   */
  enableFace: async (
    userId: string,
    orgId: string,
    portalType: PortalType,
  ): Promise<EnableFaceOutcome> =>
    db.transaction(async (tx) => {
      const [row] = await tx.orm
        .insert(memberships)
        .values({ userId, orgId, portalType, role: 'owner' })
        .onConflictDoNothing({
          target: [memberships.userId, memberships.orgId, memberships.portalType],
        })
        .returning({
          membershipId: memberships.id,
          portalType: memberships.portalType,
          role: memberships.role,
        });
      if (!row) return { reason: 'exists' };
      // A newly enabled customer face gets elecbits as its default vendor.
      if (portalType === 'customer') await connectDefaultVendor(tx, orgId);
      return { ok: true, membership: row };
    }),

  /** The full org row for the caller's own-org profile. */
  findProfile: async (id: string): Promise<OrganizationRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(organizations)
      .where(eq(organizations.id, id))
      .limit(1);
    return rows[0];
  },

  /** Update the caller's own-org profile fields. `id` is the caller's orgId (from their
   *  membership), so the WHERE is the tenant scope — a caller can only touch their own org. */
  updateProfile: async (
    id: string,
    patch: UpdateOrgProfileInput,
  ): Promise<OrganizationRow | undefined> => {
    const [row] = await db.orm
      .update(organizations)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(organizations.id, id))
      .returning();
    return row;
  },

  /**
   * Which faces this org has members on — the precondition for switching its admin console on.
   * A face counts once it holds any membership, whoever holds it.
   */
  findFaces: async (orgId: string): Promise<{ customer: boolean; vendor: boolean }> => {
    const rows = await db.orm
      .selectDistinct({ portalType: memberships.portalType })
      .from(memberships)
      .where(
        and(
          eq(memberships.orgId, orgId),
          inArray(memberships.portalType, [...ORG_FACES]),
        ),
      );
    const faces = new Set(rows.map((row) => row.portalType));
    return { customer: faces.has('customer'), vendor: faces.has('vendor') };
  },

  /** Set the org's admin-console switch; undefined when the org does not exist. */
  setAdminPortalEnabled: async (
    orgId: string,
    enabled: boolean,
  ): Promise<{ id: string; adminPortalEnabled: boolean } | undefined> => {
    const [row] = await db.orm
      .update(organizations)
      .set({ adminPortalEnabled: enabled, updatedAt: new Date() })
      .where(eq(organizations.id, orgId))
      .returning({
        id: organizations.id,
        adminPortalEnabled: organizations.adminPortalEnabled,
      });
    return row;
  },

  /**
   * Whether this user administers any org: one with the admin portal switched on in which they
   * hold a customer or vendor membership — the same facts `loadAdminOrgAccess` checks. Gates the
   * admin console's platform-wide org list.
   */
  administersAnyOrg: async (userId: string): Promise<boolean> => {
    const rows = await db.orm
      .select({ id: organizations.id })
      .from(memberships)
      .innerJoin(organizations, eq(organizations.id, memberships.orgId))
      .where(
        and(
          eq(memberships.userId, userId),
          eq(organizations.adminPortalEnabled, true),
          inArray(memberships.portalType, [...ORG_FACES]),
        ),
      )
      .limit(1);
    return rows.length > 0;
  },

  /**
   * A page of organizations, newest first by default, with the total matching the filter
   * so the caller can build the page envelope without a second round of its own. A
   * non-empty `search` matches name OR slug (case-insensitive); applied to both the page
   * and the count so `total` reflects the filter.
   */
  list: async (opts: {
    search?: string;
    sort: 'asc' | 'desc';
    limit: number;
    offset: number;
  }): Promise<{ rows: OrganizationRow[]; total: number }> => {
    const dir = opts.sort === 'asc' ? asc : desc;
    const scope = opts.search
      ? or(
          ilike(organizations.name, likePattern(opts.search)),
          ilike(organizations.slug, likePattern(opts.search)),
        )
      : undefined;
    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select()
        .from(organizations)
        .where(scope)
        // id is the unique tiebreaker: created_at can tie (same-ms inserts), and with
        // offset paging a non-unique sort key can skip or duplicate rows across pages.
        .orderBy(dir(organizations.createdAt), dir(organizations.id))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(organizations)
        .where(scope),
    ]);
    return { rows, total };
  },
});

export type OrganizationsRepository = ReturnType<typeof createOrganizationsRepository>;
