import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  assemblyProjects,
  assemblyQuotes,
  boxbuildProjects,
  boxbuildQuotes,
  sourcingProjects,
  fabProjects,
  fabQuotes,
  memberships,
  organizations,
  orgRelationships,
  projectLinks,
  projects,
  rfqRecipients,
  users,
  vendorProfiles,
} from '../../db/schema/index.js';
import type { RfqRecipientRow } from '../../db/schema/rfq.js';
import {
  DISTRIBUTOR_ORG_SLUGS,
  ELECBITS_ORG_SLUG,
  type BomType,
  type PortalType,
  type ProjectType,
  type RfqRecipientStatus,
} from '../../shared/constants/constants.js';

/** Escape LIKE/ILIKE metacharacters so a user's `%`/`_` match literally, not as wildcards
 *  (`\` is Postgres's default ILIKE escape char). Same helper the projects list uses. */
const likePattern = (term: string): string =>
  `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

/**
 * Stamp a project as having been sent to a vendor, the first time it is.
 *
 * This is the edit lock (note 38 §3.8). Vendors quote against a specific BOM at specific
 * quantities, and `bom_quote_offers` freezes pricing against the real order quantity — so once
 * an RFQ is out, a line that moves afterwards leaves a price describing a different order.
 *
 * Called from the SHARE action only. Deliberately NOT from `addElecbitsRecipient`: every project
 * gets Elecbits as a recipient the moment it is created, and that is the platform's default
 * vendor rather than a decision the customer has made. Stamping there would freeze every project
 * at birth and there would be no editable window at all.
 *
 * A one-way stamp rather than a live "has recipients" count, because the lock must not be
 * reopenable. Removing the last vendor from an RFQ — which nothing does today, but might — would
 * otherwise make a quoted project editable again.
 */
const stampProjectShared = async (tx: DbClient, projectId: string): Promise<void> => {
  await tx.orm
    .update(projects)
    .set({ sharedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(projects.id, projectId), isNull(projects.sharedAt)));
};

/**
 * Would `addElecbitsRecipient` add a recipient for this customer?
 *
 * Asked by project creation BEFORE it writes the BOM lines, because the answer decides who
 * prices them: a project the platform vendor receives is copied, and the copy is what gets
 * sourced (note 40). Kept here, next to the function whose behaviour it predicts, so the two
 * cannot answer differently.
 */
export const elecbitsIsRecipientOf = async (
  tx: DbClient,
  customerOrgId: string,
): Promise<boolean> => {
  const [elecbits] = await tx.orm
    .select({ id: organizations.id })
    .from(organizations)
    .where(eq(organizations.slug, ELECBITS_ORG_SLUG))
    .limit(1);
  return Boolean(elecbits) && elecbits.id !== customerOrgId;
};
/**
 * Share a project with the API-priced distributors, WITHOUT closing its edit window.
 *
 * The sibling of `addElecbitsRecipient` above, and for the same reason: some recipients are a
 * default of how the platform works rather than a decision somebody made, and those must not
 * stamp `projects.shared_at`.
 *
 * ⚠️ **It must not stamp.** The platform vendor auto-shares its copy here so DigiKey and Mouser
 * can price it (note 40). If that closed the edit window, the copy would be read-only before
 * anyone opened it — and reshaping what is actually being bought is the whole reason the copy
 * exists. A distributor re-prices on demand, so its quote cannot go stale the way a human's
 * can, which is the only thing the lock protects.
 *
 * A separate function rather than a flag on `upsertRecipients`: a boolean that switches off a
 * lock is something somebody passes by accident a year from now. This one cannot be called
 * without meaning it.
 *
 * Only distributors the caller actually has an ACTIVE relationship with — the vendor-side RFQ
 * gate checks the same thing, so sharing to one we are not connected to would create a row
 * they could never read.
 */
export const addDistributorRecipients = async (
  tx: DbClient,
  projectId: string,
  customerOrgId: string,
  invitedByMembershipId: string | null,
): Promise<string[]> => {
  const distributors = await tx.orm
    .select({ id: organizations.id })
    .from(organizations)
    .innerJoin(
      orgRelationships,
      and(
        eq(orgRelationships.vendorOrgId, organizations.id),
        eq(orgRelationships.customerOrgId, customerOrgId),
        eq(orgRelationships.status, 'active'),
      ),
    )
    .where(inArray(organizations.slug, [...DISTRIBUTOR_ORG_SLUGS]));
  if (distributors.length === 0) return [];

  await tx.orm
    .insert(rfqRecipients)
    .values(
      distributors.map((d) => ({
        projectId,
        orgId: customerOrgId,
        vendorOrgId: d.id,
        invitedByMembershipId,
      })),
    )
    .onConflictDoNothing({
      target: [rfqRecipients.projectId, rfqRecipients.vendorOrgId],
    });

  // Deliberately no stampProjectShared. See above.
  return distributors.map((d) => d.id);
};
/**
 * Materialise elecbits (the platform default vendor) as an RFQ recipient of a freshly-created
 * project, so it's a normal recipient everywhere — the vendor inbox, the reply gate, forwarding
 * its API quotes, and the customer's recipient list — with no special-case anywhere. Called
 * INSIDE the project-create transaction (`tx`), because the composite FK needs the project to
 * exist first, and so the recipient commits or rolls back with the project.
 *
 * Best-effort on seeding: skips if elecbits isn't present (bare dev DB) or somehow IS the
 * customer. Idempotent on `(project, vendor)`.
 */
export const addElecbitsRecipient = async (
  tx: DbClient,
  projectId: string,
  customerOrgId: string,
  invitedByMembershipId: string | null,
): Promise<void> => {
  const [elecbits] = await tx.orm
    .select({ id: organizations.id })
    .from(organizations)
    .where(eq(organizations.slug, ELECBITS_ORG_SLUG))
    .limit(1);
  if (!elecbits || elecbits.id === customerOrgId) return;

  await tx.orm
    .insert(rfqRecipients)
    .values({
      projectId,
      orgId: customerOrgId,
      vendorOrgId: elecbits.id,
      invitedByMembershipId,
    })
    .onConflictDoNothing({
      target: [rfqRecipients.projectId, rfqRecipients.vendorOrgId],
    });
};

/** Set one vendor's recipient status on a project (tx-scoped). Shared by the sync below, and by
 *  any feature that must flip a status inside its own write — component sourcing marks elecbits
 *  submitted in the same transaction as the forward it reports. */
export const setRecipientStatusTx = (
  tx: DbClient,
  projectId: string,
  vendorOrgId: string,
  status: RfqRecipientStatus,
): Promise<unknown> =>
  tx.orm
    .update(rfqRecipients)
    .set({ status, updatedAt: new Date() })
    .where(
      and(
        eq(rfqRecipients.projectId, projectId),
        eq(rfqRecipients.vendorOrgId, vendorOrgId),
      ),
    );

/**
 * Promote a recipient from `pending` to `submitted` — and only from `pending`.
 *
 * The guard is the point. Component sourcing quotes line by line, so its automated forward fires
 * once per line and can still be running after the customer has accepted (the grid fills
 * progressively, and nothing stops them accepting early). An unguarded write would demote that
 * `accepted` back to `submitted`, leaving the RFQ inbox disagreeing with an acceptance that is
 * still recorded on the quote line.
 *
 * Stated as `= 'pending'` rather than `!= 'accepted'` deliberately: this is a promotion from
 * not-yet-quoted, and spelling it that way keeps it correct if another status is ever added.
 */
export const markRecipientSubmittedIfPending = (
  tx: DbClient,
  projectId: string,
  vendorOrgId: string,
): Promise<unknown> =>
  tx.orm
    .update(rfqRecipients)
    .set({ status: 'submitted', updatedAt: new Date() })
    .where(
      and(
        eq(rfqRecipients.projectId, projectId),
        eq(rfqRecipients.vendorOrgId, vendorOrgId),
        eq(rfqRecipients.status, 'pending'),
      ),
    );

/**
 * Keep the RFQ recipient statuses in step with a project's ACCEPTED quote — the one bit of
 * accept/un-accept logic that's identical for every service (fab, assembly, …), so it lives
 * here and each feature's accept flow calls it inside its own transaction.
 *
 * `previousVendorOrgId` is the vendor whose selection WAS accepted (null if none);
 * `newVendorOrgId` is the vendor being accepted now (null on un-accept). The previous vendor
 * reverts to `submitted` (its quote is still forwarded, just no longer chosen) unless it's the
 * same vendor being re-accepted; the new vendor becomes `accepted`. Switching A -> B therefore
 * flips A back to `submitted` and B to `accepted` in one step. Must run in the SAME transaction
 * that writes the quote sheet's `accepted_org_selection_id`, or the mirror can drift.
 */
export const syncAcceptedRecipient = async (
  tx: DbClient,
  projectId: string,
  previousVendorOrgId: string | null,
  newVendorOrgId: string | null,
): Promise<void> => {
  if (previousVendorOrgId && previousVendorOrgId !== newVendorOrgId) {
    await setRecipientStatusTx(tx, projectId, previousVendorOrgId, 'submitted');
  }
  if (newVendorOrgId) {
    await setRecipientStatusTx(tx, projectId, newVendorOrgId, 'accepted');
  }
};

/** One shared project as the vendor's inbox needs it: the recipient state + the project
 *  summary (name/description coalesced from its detail table) + the customer org that shared it. */
export interface RfqInboxRow {
  recipientId: string;
  status: RfqRecipientStatus;
  sharedAt: Date;
  projectId: string;
  projectType: ProjectType;
  /** The BOM kind, for a sourcing project only — null for every other kind, because
   *  `sourcing_projects` is left-joined and only it has the column. */
  bomType: BomType | null;
  name: string;
  description: string | null;
  projectCreatedAt: Date;
  customerOrgId: string;
  customerOrgName: string;
  /** The caller's own copy of this project, if it has made one. Null for every vendor but the
   *  platform one, because nobody else can copy. */
  copiedProjectId: string | null;
}

/**
 * Data access for RFQ shares (rfq_recipients). Org-scoped on the customer side; the vendor
 * gate reads a single recipient row by (project, vendor). The only place these rows are
 * touched.
 *
 * "Can I share with this vendor" is two facts, both read here: a LIVE `org_relationships`
 * link (it's my vendor) AND a verified `vendor_profiles` row (the platform has KYC'd it).
 */

/** A recipient row joined to its vendor org's name, for the customer's recipient list. */
export type RfqRecipientWithOrgRow = RfqRecipientRow & { vendorName: string };

export const createRfqRepository = (db: DbClient) => ({
  /** The shared `projects` row IF it belongs to this org — the share's target check (a clean
   *  404 instead of a composite-FK violation on insert). Returns the kind too. */
  findProject: async (
    orgId: string,
    projectId: string,
  ): Promise<{ id: string; type: ProjectType } | undefined> => {
    const rows = await db.orm
      .select({ id: projects.id, type: projects.type })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  /**
   * Whether the project's quote has already been ACCEPTED — which closes its RFQ (no new
   * vendors). The accepted flag lives on the per-kind quote sheet (`accepted_org_selection_id`),
   * so this dispatches by project type. Component-sourcing has no such accept model yet, so it
   * never blocks.
   */
  hasAcceptedQuote: async (projectId: string, type: string): Promise<boolean> => {
    if (type === 'pcb_fabrication') {
      const rows = await db.orm
        .select({ id: fabQuotes.id })
        .from(fabQuotes)
        .where(
          and(
            eq(fabQuotes.projectId, projectId),
            isNotNull(fabQuotes.acceptedOrgSelectionId),
          ),
        )
        .limit(1);
      return rows.length > 0;
    }
    if (type === 'pcb_assembly') {
      const rows = await db.orm
        .select({ id: assemblyQuotes.id })
        .from(assemblyQuotes)
        .where(
          and(
            eq(assemblyQuotes.projectId, projectId),
            isNotNull(assemblyQuotes.acceptedOrgSelectionId),
          ),
        )
        .limit(1);
      return rows.length > 0;
    }
    if (type === 'boxbuild') {
      const rows = await db.orm
        .select({ id: boxbuildQuotes.id })
        .from(boxbuildQuotes)
        .where(
          and(
            eq(boxbuildQuotes.projectId, projectId),
            isNotNull(boxbuildQuotes.acceptedOrgSelectionId),
          ),
        )
        .limit(1);
      return rows.length > 0;
    }
    // Component sourcing deliberately reports FALSE, so sharing stays open after an acceptance:
    // its quotes settle per BOM line, and a customer who has accepted 20 of 100 lines is still
    // sourcing the rest — closing the RFQ then would block them from inviting anyone else.
    // "The RFQ is closed" only becomes meaningful for CS at checkout (docs/23 §10).
    return false;
  },

  /**
   * Of the given vendor ids, the ones ELIGIBLE to receive this customer's RFQ: an active
   * vendor relationship AND a platform-verified vendor profile. Anything the caller passed
   * that isn't in the result is either not their vendor or not KYC-verified — the service
   * rejects those. Empty `ids` short-circuits (an empty `inArray` is an invalid query).
   */
  filterEligibleVendorIds: async (
    customerOrgId: string,
    ids: string[],
  ): Promise<string[]> => {
    if (ids.length === 0) return [];
    const rows = await db.orm
      .select({ vendorOrgId: orgRelationships.vendorOrgId })
      .from(orgRelationships)
      .innerJoin(
        vendorProfiles,
        and(
          eq(vendorProfiles.orgId, orgRelationships.vendorOrgId),
          eq(vendorProfiles.vendorVerified, true),
        ),
      )
      .where(
        and(
          eq(orgRelationships.customerOrgId, customerOrgId),
          eq(orgRelationships.status, 'active'),
          inArray(orgRelationships.vendorOrgId, ids),
        ),
      );
    return rows.map((r) => r.vendorOrgId);
  },

  /** Whether `vendorOrgId` is currently an active vendor of `customerOrgId` — the live half of
   *  the vendor reply gate (a share can outlive the relationship it was granted under). */
  isActiveVendor: async (
    customerOrgId: string,
    vendorOrgId: string,
  ): Promise<boolean> => {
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

  /** Of the given vendor ids, the ones ALREADY shared this project (existing recipient rows) —
   *  so the service can reject a re-share. Empty `ids` short-circuits. */
  findExistingRecipientIds: async (
    projectId: string,
    ids: string[],
  ): Promise<string[]> => {
    if (ids.length === 0) return [];
    const rows = await db.orm
      .select({ vendorOrgId: rfqRecipients.vendorOrgId })
      .from(rfqRecipients)
      .where(
        and(
          eq(rfqRecipients.projectId, projectId),
          inArray(rfqRecipients.vendorOrgId, ids),
        ),
      );
    return rows.map((r) => r.vendorOrgId);
  },

  /** Set a vendor's recipient status on a project (`pending` <-> `submitted`). Idempotent; a
   *  no-op if the vendor isn't a recipient (the caller gates that). */
  setRecipientStatus: async (
    projectId: string,
    vendorOrgId: string,
    status: RfqRecipientStatus,
  ): Promise<void> => {
    await db.orm
      .update(rfqRecipients)
      .set({ status, updatedAt: new Date() })
      .where(
        and(
          eq(rfqRecipients.projectId, projectId),
          eq(rfqRecipients.vendorOrgId, vendorOrgId),
        ),
      );
  },

  /** Share the project with these vendors — one row per (project, vendor). A re-send of an
   *  already-shared vendor is a no-op (keeps its status, e.g. an existing `submitted`), so the
   *  call is idempotent. `values` is assumed already validated + deduped by the service. */
  upsertRecipients: async (
    values: (typeof rfqRecipients.$inferInsert)[],
  ): Promise<void> => {
    if (values.length === 0) return;
    await db.transaction(async (tx) => {
      await tx.orm
        .insert(rfqRecipients)
        .values(values)
        .onConflictDoNothing({
          target: [rfqRecipients.projectId, rfqRecipients.vendorOrgId],
        });
      // Every row in one call names the same project (the service shares ONE project with a set
      // of vendors), so the stamp is taken once, from the first.
      await stampProjectShared(tx, values[0].projectId);
    });
  },

  /** Every vendor a project has been shared with (customer-scoped), each joined to its org
   *  name. Newest share first. */
  listRecipientsByProject: async (
    orgId: string,
    projectId: string,
  ): Promise<RfqRecipientWithOrgRow[]> =>
    db.orm
      .select({
        id: rfqRecipients.id,
        projectId: rfqRecipients.projectId,
        orgId: rfqRecipients.orgId,
        vendorOrgId: rfqRecipients.vendorOrgId,
        invitedByMembershipId: rfqRecipients.invitedByMembershipId,
        status: rfqRecipients.status,
        createdAt: rfqRecipients.createdAt,
        updatedAt: rfqRecipients.updatedAt,
        vendorName: organizations.name,
      })
      .from(rfqRecipients)
      .innerJoin(organizations, eq(organizations.id, rfqRecipients.vendorOrgId))
      .where(and(eq(rfqRecipients.orgId, orgId), eq(rfqRecipients.projectId, projectId)))
      .orderBy(rfqRecipients.createdAt),

  /** One recipient row by (project, vendor) — the vendor gate's first half ("was I shared
   *  this project"). Carries the customer `orgId` so the caller can then check the live
   *  relationship. */
  findRecipient: async (
    projectId: string,
    vendorOrgId: string,
  ): Promise<RfqRecipientRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(rfqRecipients)
      .where(
        and(
          eq(rfqRecipients.projectId, projectId),
          eq(rfqRecipients.vendorOrgId, vendorOrgId),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /**
   * The vendor's RFQ inbox: a page of projects shared WITH this vendor, newest share first
   * (or oldest with `sort:'asc'`). Anchored on `rfq_recipients` (vendor-scoped), joined to the
   * `projects` supertype for kind + created-at, to the detail tables for the display
   * name/description (exactly one is non-null per project, so they coalesce), and to the
   * customer org that sent it. Optional `status` narrows to pending/submitted and `type` to one
   * kind of project; `search`
   * matches the coalesced name OR description. Returns the total matching the filter too, for
   * the page envelope.
   */
  listInboxForVendor: async (
    vendorOrgId: string,
    opts: {
      status?: RfqRecipientStatus;
      type?: ProjectType;
      search?: string;
      sort: 'asc' | 'desc';
      limit: number;
      offset: number;
    },
  ): Promise<{ rows: RfqInboxRow[]; total: number }> => {
    const dir = opts.sort === 'asc' ? asc : desc;
    // One coalesce per display field across EVERY detail table — a project has exactly one
    // detail row, so exactly one side is non-null. Every kind must appear here: a table left
    // out does not hide its projects, it lists them with a null name, which is worse.
    // Box build calls the column `project_name`; the coalesce is what normalises that away.
    const name = sql<string>`coalesce(${sourcingProjects.name}, ${assemblyProjects.name}, ${fabProjects.name}, ${boxbuildProjects.projectName})`;
    const description = sql<
      string | null
    >`coalesce(${sourcingProjects.description}, ${assemblyProjects.description}, ${fabProjects.description}, ${boxbuildProjects.description})`;

    const scope = and(
      eq(rfqRecipients.vendorOrgId, vendorOrgId),
      opts.status ? eq(rfqRecipients.status, opts.status) : undefined,
      opts.type ? eq(projects.type, opts.type) : undefined,
      opts.search
        ? sql`(${name} ILIKE ${likePattern(opts.search)} OR ${description} ILIKE ${likePattern(opts.search)})`
        : undefined,
    );

    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select({
          recipientId: rfqRecipients.id,
          status: rfqRecipients.status,
          sharedAt: rfqRecipients.createdAt,
          projectId: projects.id,
          projectType: projects.type,
          // The table is already left-joined below for the name coalesce.
          bomType: sourcingProjects.bomType,
          name,
          description,
          projectCreatedAt: projects.createdAt,
          customerOrgId: organizations.id,
          customerOrgName: organizations.name,
          copiedProjectId: projectLinks.copyProjectId,
        })
        .from(rfqRecipients)
        .innerJoin(projects, eq(projects.id, rfqRecipients.projectId))
        .leftJoin(sourcingProjects, eq(sourcingProjects.id, projects.id))
        .leftJoin(assemblyProjects, eq(assemblyProjects.id, projects.id))
        .leftJoin(fabProjects, eq(fabProjects.id, projects.id))
        .leftJoin(boxbuildProjects, eq(boxbuildProjects.id, projects.id))
        // The customer org that shared it (the project's owner).
        .innerJoin(organizations, eq(organizations.id, projects.orgId))
        /*
         * "Have I already copied this one?" — answered in the list rather than by a second
         * endpoint, because the inbox is where the copy button lives and it is the only place
         * the answer changes what the caller does.
         *
         * Scoped to the CALLER's own links, so every other vendor reads null — not by a rule
         * that could be forgotten, but because they have no links to read. The join adds no
         * rows: `uq_project_links_origin_copy_org` makes (origin, copy_org) unique.
         */
        .leftJoin(
          projectLinks,
          and(
            eq(projectLinks.originProjectId, projects.id),
            eq(projectLinks.copyOrgId, vendorOrgId),
          ),
        )
        .where(scope)
        // Newest share first; recipient id as the unique tiebreaker so offset paging can't
        // skip or duplicate rows.
        .orderBy(dir(rfqRecipients.createdAt), dir(rfqRecipients.id))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(rfqRecipients)
        .innerJoin(projects, eq(projects.id, rfqRecipients.projectId))
        .leftJoin(sourcingProjects, eq(sourcingProjects.id, projects.id))
        .leftJoin(assemblyProjects, eq(assemblyProjects.id, projects.id))
        .leftJoin(fabProjects, eq(fabProjects.id, projects.id))
        .leftJoin(boxbuildProjects, eq(boxbuildProjects.id, projects.id))
        .where(scope),
    ]);
    return { rows: rows as RfqInboxRow[], total };
  },

  // --- Notification lookups (who an RFQ share emails, and what the mail names) ---

  /** A project's display name, coalesced across the detail tables exactly as the inbox does. */
  findProjectName: async (projectId: string): Promise<string | undefined> => {
    const rows = await db.orm
      .select({
        name: sql<string>`coalesce(${sourcingProjects.name}, ${assemblyProjects.name}, ${fabProjects.name}, ${boxbuildProjects.projectName})`,
      })
      .from(projects)
      .leftJoin(sourcingProjects, eq(sourcingProjects.id, projects.id))
      .leftJoin(assemblyProjects, eq(assemblyProjects.id, projects.id))
      .leftJoin(fabProjects, eq(fabProjects.id, projects.id))
      .leftJoin(boxbuildProjects, eq(boxbuildProjects.id, projects.id))
      .where(eq(projects.id, projectId))
      .limit(1);
    return rows[0]?.name ?? undefined;
  },

  findOrgName: async (orgId: string): Promise<string | undefined> => {
    const rows = await db.orm
      .select({ name: organizations.name })
      .from(organizations)
      .where(eq(organizations.id, orgId))
      .limit(1);
    return rows[0]?.name;
  },

  /** The person behind a membership, if their account is still active. */
  findMemberContact: async (
    membershipId: string,
  ): Promise<{ email: string; fullName: string | null } | undefined> => {
    const rows = await db.orm
      .select({ email: users.email, fullName: users.fullName })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(memberships.id, membershipId), eq(users.isActive, true)))
      .limit(1);
    return rows[0];
  },

  /** The owner of each org's `portal` face, with active accounts only. An org with no such
   *  owner is simply absent. Empty `orgIds` short-circuits. */
  findOwnerContacts: async (
    orgIds: string[],
    portal: PortalType,
  ): Promise<{ orgId: string; email: string }[]> => {
    if (orgIds.length === 0) return [];
    return db.orm
      .select({ orgId: memberships.orgId, email: users.email })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(
        and(
          inArray(memberships.orgId, orgIds),
          eq(memberships.portalType, portal),
          eq(memberships.role, 'owner'),
          eq(users.isActive, true),
        ),
      );
  },
});

export type RfqRepository = ReturnType<typeof createRfqRepository>;
