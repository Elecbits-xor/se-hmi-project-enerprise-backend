import { and, desc, eq, ilike, ne, or, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { organizations, orgRelationships } from '../../db/schema/index.js';
import type {
  ListableRelationshipStatus,
  RelationshipStatus,
} from '../../shared/constants/constants.js';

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
});

export type RelationshipsRepository = ReturnType<typeof createRelationshipsRepository>;
