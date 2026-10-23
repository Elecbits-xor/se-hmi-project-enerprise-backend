import { and, asc, desc, eq, ilike, or, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  organizations,
  orgRelationships,
  projects,
  rfqRecipients,
  vendorProfiles,
  vendorServiceOfferings,
} from '../../db/schema/index.js';
import type { VendorBasicDetails, VendorDocuments } from '../../db/schema/vendor.js';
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
  // Present on a customer row: projects that customer owns and has shared with the caller.
  projectCount?: number;
};

// Just enough of an org to render it as the other side of a link.
export type PartnerOrgRef = { orgId: string; name: string; slug: string };

// The pieces the customer's vendor-detail view is assembled from: the link's state, the vendor
// org, its verification + public basics, the services it actively offers, and which compliance
// certificates it has on file. `basicDetails` / `vendorVerified` come from the vendor's profile,
// which may not exist (null) for a bare vendor.
export type VendorDetailParts = {
  org: PartnerOrgRef;
  relationshipId: string;
  relationshipStatus: RelationshipStatus;
  // When this link was formed, and when it last changed. The profile's "Linked" date is this,
  // not the vendor org's own birthday — a cold load has no list row to read it from.
  connectedAt: Date;
  relationshipUpdatedAt: Date;
  vendorVerified: boolean;
  basicDetails: VendorBasicDetails | null;
  serviceCategories: string[];
  certificates: { name: string; verified: boolean }[];
};

// The compliance documents surfaced to a customer, and the display name for each. Only these
// keys are exposed, and only when the vendor has actually uploaded that document (the array is
// non-empty) — everything else in `documents` (cheques, NDAs, internal proofs) stays private.
const CERTIFICATE_DOCS: { key: keyof VendorDocuments; name: string }[] = [
  { key: 'panCardDocs', name: 'PAN Card' },
  { key: 'addressProofs', name: 'Address Proof' },
  { key: 'gstDetailsFormDocs', name: 'GST Details' },
  { key: 'tradeLicenseProofs', name: 'Trade License' },
  { key: 'bankVerificationLetterDocs', name: 'Bank Verification' },
];

/** Escape LIKE/ILIKE metacharacters so a user's `%`/`_` match literally, not as wildcards
 *  (`\` is Postgres's default ILIKE escape char). Same helper the org/projects lists use. */
const likePattern = (term: string): string =>
  `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

/**
 * Auto-connect an org (as the CUSTOMER) to the platform default vendor, elecbits.
 *
 * Called wherever a CUSTOMER FACE comes into existence — self-serve customer signup, creating a
 * customer org, and enabling the customer face on an existing org — so the invariant "every
 * customer has elecbits as a vendor" holds however that face is created. One implementation the
 * three call sites share, so they can't drift.
 *
 * Best-effort: if elecbits isn't seeded (looked up by slug) the connect is simply skipped, so it
 * never fails the operation that triggered it. Idempotent on the `(customer, vendor)` unique, and
 * a no-op if the org somehow IS elecbits. Pass the caller's transaction (`tx`, itself a DbClient)
 * so the link commits/rolls back with the face it belongs to.
 */
export const connectDefaultVendor = async (
  tx: DbClient,
  customerOrgId: string,
): Promise<void> => {
  const [elecbits] = await tx.orm
    .select({ id: organizations.id })
    .from(organizations)
    .where(eq(organizations.slug, ELECBITS_ORG_SLUG))
    .limit(1);
  // Not seeded, or the org is elecbits itself — nothing to connect.
  if (!elecbits || elecbits.id === customerOrgId) return;

  await tx.orm
    .insert(orgRelationships)
    .values({ customerOrgId, vendorOrgId: elecbits.id, status: 'active' })
    .onConflictDoNothing({
      target: [orgRelationships.customerOrgId, orgRelationships.vendorOrgId],
    });
};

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
   * `status` defaults to live links. `all` includes removed ones, which stay in the table as
   * history. `projects` narrows either list by whether any project has been shared between the
   * two for quoting (see `sharedProjectCount`). `search` matches the partner org's name, slug, or
   * id (case-insensitive), applied to page and count alike so `total` reflects the filter.
   * Ordered by when the link was made — newest first unless `sort` is `asc` — with id as the
   * unique tiebreaker so offset paging can't skip or duplicate rows.
   */
  listPartners: async (opts: {
    orgId: string;
    partnerSide: 'customer' | 'vendor';
    search?: string;
    status?: 'active' | 'removed' | 'all';
    projects?: 'with' | 'without';
    sort?: 'asc' | 'desc';
    limit: number;
    offset: number;
  }): Promise<{ rows: PartnerRelationshipRow[]; total: number }> => {
    const dir = opts.sort === 'asc' ? asc : desc;
    // The caller is at the opposite end from the partner they're listing.
    const callerColumn =
      opts.partnerSide === 'vendor'
        ? orgRelationships.customerOrgId
        : orgRelationships.vendorOrgId;
    const partnerColumn =
      opts.partnerSide === 'vendor'
        ? orgRelationships.vendorOrgId
        : orgRelationships.customerOrgId;
    /*
     * The RFQs between the two orgs, counted from whichever end is asking. Always a project the
     * CUSTOMER owns with an RFQ row naming the VENDOR:
     *
     *   customer list  the projects this customer has sent the caller to quote
     *   vendor list    the projects the caller has sent this vendor to quote
     */
    const sharedProjectCount =
      opts.partnerSide === 'customer'
        ? sql<number>`(
            SELECT count(*)::int FROM ${projects}
            WHERE ${projects.orgId} = ${organizations.id}
              AND EXISTS (
                SELECT 1 FROM ${rfqRecipients}
                WHERE ${rfqRecipients.projectId} = ${projects.id}
                  AND ${rfqRecipients.vendorOrgId} = ${opts.orgId}
              )
          )`
        : sql<number>`(
            SELECT count(*)::int FROM ${projects}
            WHERE ${projects.orgId} = ${opts.orgId}
              AND EXISTS (
                SELECT 1 FROM ${rfqRecipients}
                WHERE ${rfqRecipients.projectId} = ${projects.id}
                  AND ${rfqRecipients.vendorOrgId} = ${organizations.id}
              )
          )`;
    const scope = and(
      eq(callerColumn, opts.orgId),
      opts.status === 'all'
        ? undefined
        : eq(orgRelationships.status, opts.status === 'removed' ? 'removed' : 'active'),
      opts.search
        ? or(
            ilike(organizations.name, likePattern(opts.search)),
            ilike(organizations.slug, likePattern(opts.search)),
            // The id on the row is the partner org's. A uuid column has no ILIKE, so match its text.
            ilike(sql`cast(${organizations.id} as text)`, likePattern(opts.search)),
          )
        : undefined,
      sharedProjectCount && opts.projects === 'with'
        ? sql`${sharedProjectCount} > 0`
        : sharedProjectCount && opts.projects === 'without'
          ? sql`${sharedProjectCount} = 0`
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
          ...(sharedProjectCount ? { projectCount: sharedProjectCount } : {}),
        })
        .from(orgRelationships)
        .innerJoin(organizations, eq(partnerColumn, organizations.id))
        .where(scope)
        // By link date; id as the unique tiebreaker so offset paging can't skip or duplicate
        // rows when two relationships share a created_at.
        .orderBy(dir(orgRelationships.createdAt), dir(orgRelationships.id))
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
  /**
   * Whether `vendorOrgId` may act for `customerOrgId` from its admin console: the vendor org has
   * the console switched on and an ACTIVE link to that customer. A removed link, or a console
   * that is off, answers false. Gates `actForCustomer`.
   */
  canActForCustomer: async (
    vendorOrgId: string,
    customerOrgId: string,
  ): Promise<boolean> => {
    const rows = await db.orm
      .select({ id: orgRelationships.id })
      .from(orgRelationships)
      .innerJoin(organizations, eq(organizations.id, orgRelationships.vendorOrgId))
      .where(
        and(
          eq(orgRelationships.vendorOrgId, vendorOrgId),
          eq(orgRelationships.customerOrgId, customerOrgId),
          eq(orgRelationships.status, 'active'),
          eq(organizations.adminPortalEnabled, true),
        ),
      )
      .limit(1);
    return rows.length > 0;
  },

  /**
   * Whether `customerOrgId` holds an ACTIVE link with `vendorOrgId` as its vendor. A removed link
   * answers false. Unlike `canActForCustomer` it says nothing about the vendor's admin console:
   * it is the plain "is this one of their customers right now" a vendor-side read gates on.
   */
  isActiveLink: async (customerOrgId: string, vendorOrgId: string): Promise<boolean> => {
    const rows = await db.orm
      .select({ id: orgRelationships.id })
      .from(orgRelationships)
      .where(
        and(
          eq(orgRelationships.customerOrgId, customerOrgId),
          eq(orgRelationships.vendorOrgId, vendorOrgId),
          eq(orgRelationships.status, 'active'),
        ),
      )
      .limit(1);
    return rows.length > 0;
  },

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

  /**
   * One vendor's detail for the customer that sources from it: gated by an EXISTING link (any
   * status) between them — a vendor the caller isn't connected to returns undefined (404). The
   * vendor's profile (verification + public basics + documents) and active service categories
   * are joined in; a vendor with no profile yet yields `vendorVerified: false`, null basics, no
   * services, no certificates.
   *
   * Certificates are derived, not raw: for the whitelisted compliance docs, one entry per
   * category the vendor has actually FILLED, each `verified` iff the vendor is KYC-verified. The
   * underlying files are never exposed.
   */
  getVendorDetail: async (
    customerOrgId: string,
    vendorOrgId: string,
  ): Promise<VendorDetailParts | undefined> => {
    // The link is the access gate + carries the current status; the org gives name/slug.
    const [link] = await db.orm
      .select({
        relationshipId: orgRelationships.id,
        status: orgRelationships.status,
        connectedAt: orgRelationships.createdAt,
        updatedAt: orgRelationships.updatedAt,
        orgId: organizations.id,
        name: organizations.name,
        slug: organizations.slug,
      })
      .from(orgRelationships)
      .innerJoin(organizations, eq(organizations.id, orgRelationships.vendorOrgId))
      .where(
        and(
          eq(orgRelationships.customerOrgId, customerOrgId),
          eq(orgRelationships.vendorOrgId, vendorOrgId),
        ),
      )
      .limit(1);
    if (!link) return undefined;

    const [profile] = await db.orm
      .select({
        id: vendorProfiles.id,
        vendorVerified: vendorProfiles.vendorVerified,
        basicDetails: vendorProfiles.basicDetails,
        documents: vendorProfiles.documents,
      })
      .from(vendorProfiles)
      .where(eq(vendorProfiles.orgId, vendorOrgId))
      .limit(1);

    // Active service categories, only if the vendor has a profile to hang them off.
    const serviceCategories = profile
      ? (
          await db.orm
            .select({ category: vendorServiceOfferings.serviceCategory })
            .from(vendorServiceOfferings)
            .where(
              and(
                eq(vendorServiceOfferings.vendorProfileId, profile.id),
                eq(vendorServiceOfferings.offeringStatus, 'active'),
              ),
            )
        ).map((r) => r.category)
      : [];

    const vendorVerified = profile?.vendorVerified ?? false;
    const documents = profile?.documents ?? null;
    // A certificate shows only when its document array is present and non-empty; its verified
    // flag is the vendor's KYC status.
    const certificates = CERTIFICATE_DOCS.flatMap(({ key, name }) => {
      const files = documents ? documents[key] : undefined;
      return Array.isArray(files) && files.length > 0
        ? [{ name, verified: vendorVerified }]
        : [];
    });

    return {
      org: { orgId: link.orgId, name: link.name, slug: link.slug },
      relationshipId: link.relationshipId,
      relationshipStatus: link.status,
      connectedAt: link.connectedAt,
      relationshipUpdatedAt: link.updatedAt,
      vendorVerified,
      basicDetails: profile?.basicDetails ?? null,
      serviceCategories,
      certificates,
    };
  },
});

// The removed link (relationship row + its vendor org) on success, or why it was refused
// ('protected' = the elecbits default vendor, which can't be removed).
export type RemoveVendorOutcome =
  | { ok: true; vendor: PartnerOrgRef; rel: RelationshipRow }
  | { reason: 'not_found' | 'already_removed' | 'protected' };

export type RelationshipsRepository = ReturnType<typeof createRelationshipsRepository>;
