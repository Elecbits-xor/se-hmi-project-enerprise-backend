import { and, desc, eq, ilike, or, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { organizations, orgRelationships } from '../../db/schema/index.js';
import {
  ELECBITS_ORG_SLUG,
  type RelationshipStatus,
} from '../../shared/constants/constants.js';

type RelationshipRow = typeof orgRelationships.$inferSelect;

/**
 * Data access for customer<->vendor relationships. Org-scoped: every query is bounded by the
 * caller's org id (tenant isolation). The customer side reads org_relationships where it is
 * the customer, joined to the vendor org for name/slug. The only place these rows are read.
 *
 * Rows are CREATED elsewhere — when a partner invite is accepted (features/org-invites), in
 * the same transaction that closes the invite — so there is no insert here.
 */

// The joined shape a partner list returns: the link's state plus the org on the OTHER side.
// Deliberately says "partner", not "vendor" — the same row serves the customer's vendor list
// and the vendor's customer list, which are one query read from opposite ends.
export type PartnerRelationshipRow = {
  relationshipId: string;
  status: RelationshipStatus;
  partnerId: string;
  partnerName: string;
  partnerSlug: string;
  createdAt: Date;
  updatedAt: Date;
};

// Just enough of an org to render it as the other side of a link.
export type PartnerOrgRef = { orgId: string; name: string; slug: string };

/** Escape LIKE/ILIKE metacharacters so a user's `%`/`_` match literally, not as wildcards
 *  (`\` is Postgres's default ILIKE escape char). Same helper the org/projects lists use. */
const likePattern = (term: string): string =>
  `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

export const createRelationshipsRepository = (db: DbClient) => ({
  /**
   * A page of the org's partners on one side of the link, plus the total matching the filter
   * so the caller can build the page envelope without a second round of its own.
   *
   * `partnerSide` says which end the OTHER org sits at, and therefore which end the caller
   * sits at: 'vendor' gives a customer its vendors, 'customer' gives a vendor its customers.
   * One query, read from either end — the direction lives in `org_relationships` itself, so a
   * mirrored copy of this would only be able to drift.
   *
   * Only live links are returned — a removed one is soft-deleted and never listed, which is
   * why there is no status filter to pass. `search` matches the partner org's name OR slug
   * (case-insensitive), applied to page and count alike so `total` reflects the filter.
   * Ordered newest-added first (created_at, id as the unique tiebreaker so offset paging
   * can't skip or duplicate rows).
   */
  listPartners: async (opts: {
    orgId: string;
    partnerSide: 'customer' | 'vendor';
    search?: string;
    limit: number;
    offset: number;
  }): Promise<{ rows: PartnerRelationshipRow[]; total: number }> => {
    // The caller is at the opposite end from the partner they're listing.
    const callerColumn =
      opts.partnerSide === 'vendor'
        ? orgRelationships.customerOrgId
        : orgRelationships.vendorOrgId;
    const partnerColumn =
      opts.partnerSide === 'vendor'
        ? orgRelationships.vendorOrgId
        : orgRelationships.customerOrgId;
    const scope = and(
      eq(callerColumn, opts.orgId),
      eq(orgRelationships.status, 'active'),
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
          partnerId: organizations.id,
          partnerName: organizations.name,
          partnerSlug: organizations.slug,
          createdAt: orgRelationships.createdAt,
          updatedAt: orgRelationships.updatedAt,
        })
        .from(orgRelationships)
        .innerJoin(organizations, eq(partnerColumn, organizations.id))
        .where(scope)
        // Newest-added first; id as the unique tiebreaker so offset paging can't skip or
        // duplicate rows when two relationships share a created_at.
        .orderBy(desc(orgRelationships.createdAt), desc(orgRelationships.id))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(orgRelationships)
        .innerJoin(organizations, eq(partnerColumn, organizations.id))
        .where(scope),
    ]);
    return { rows, total };
  },

  /**
   * Soft-delete a vendor link: set it to 'removed' (the row stays, so history survives and a
   * later re-accept reactivates it). Race-safe — reads + locks the relationship, and only a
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
});

// The removed link (relationship row + its vendor org) on success, or why it was refused
// ('protected' = the elecbits default vendor, which can't be removed).
export type RemoveVendorOutcome =
  | { ok: true; vendor: PartnerOrgRef; rel: RelationshipRow }
  | { reason: 'not_found' | 'already_removed' | 'protected' };

export type RelationshipsRepository = ReturnType<typeof createRelationshipsRepository>;
