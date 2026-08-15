import { asc, desc, eq, ilike, or, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { organizations } from '../../db/schema/index.js';
import type { UpdateOrgProfileInput } from './organizations.schema.js';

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
  findById: async (id: string): Promise<{ id: string } | undefined> => {
    const rows = await db.orm
      .select({ id: organizations.id })
      .from(organizations)
      .where(eq(organizations.id, id))
      .limit(1);
    return rows[0];
  },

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
