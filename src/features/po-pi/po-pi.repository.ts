import { and, asc, desc, eq, getTableColumns, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  assemblyProjects,
  csProjects,
  fabProjects,
  organizations,
  poPiAgreements,
  projects,
} from '../../db/schema/index.js';
import type { PoPiAgreementRow } from '../../db/schema/po-pi.js';
import type { PoPiStatus, ProjectType } from '../../shared/constants/constants.js';
import { syncAcceptedRecipient } from '../rfq/rfq.repository.js';

/**
 * Data access for the PO→PI handshake (po_pi_agreements). One row per (project, vendor); the
 * lifecycle is driven by status-precondition UPDATEs (optimistic concurrency), so a transition
 * that no longer applies matches 0 rows and the caller maps it to a 409. The `pi_accepted`
 * transition also flips the vendor's RFQ recipient to `accepted` in the same transaction — the
 * one place that status is set (a vendor is `accepted` only once the whole deal is done).
 */

/** Terminal statuses — a row here is done and can be reset + re-issued by a fresh PO. */
const TERMINAL: readonly PoPiStatus[] = ['po_rejected', 'pi_rejected', 'cancelled'];

/** An agreement row joined to its vendor org's name — for the single-agreement responses. */
export type PoPiAgreementWithVendorRow = PoPiAgreementRow & { vendorOrgName: string };

/** A list row: the agreement's state + its project summary + the counterparty org. */
export interface PoPiListRow {
  id: string;
  status: PoPiStatus;
  projectId: string;
  projectType: ProjectType;
  projectName: string;
  counterpartyOrgId: string;
  counterpartyOrgName: string;
  createdAt: Date;
  updatedAt: Date;
}

/** Escape LIKE/ILIKE metacharacters so a user's `%`/`_` match literally. */
const likePattern = (term: string): string =>
  `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

/** Coalesced project name across the detail tables (exactly one is non-null per project). */
const projectName = sql<string>`coalesce(${csProjects.name}, ${assemblyProjects.name}, ${fabProjects.name})`;
const projectDescription = sql<
  string | null
>`coalesce(${csProjects.description}, ${assemblyProjects.description}, ${fabProjects.description})`;

export const createPoPiRepository = (db: DbClient) => ({
  /** The agreement for a (project, vendor) pair, if any. */
  findByProjectVendor: async (
    projectId: string,
    vendorOrgId: string,
  ): Promise<PoPiAgreementRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(poPiAgreements)
      .where(
        and(
          eq(poPiAgreements.projectId, projectId),
          eq(poPiAgreements.vendorOrgId, vendorOrgId),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /** The NON-TERMINAL agreement for a project, if any — the single-active guard (a new PO is
   *  refused while one exists) and the un-select lock (§4.2). At most one by construction. */
  findActiveByProject: async (
    projectId: string,
  ): Promise<PoPiAgreementRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(poPiAgreements)
      .where(
        and(
          eq(poPiAgreements.projectId, projectId),
          sql`${poPiAgreements.status} <> all(${TERMINAL})`,
        ),
      )
      .limit(1);
    return rows[0];
  },

  /** One agreement by (project, vendor), joined to the vendor org name — for rendering the vendor
   *  detail view. */
  findRenderableByProjectVendor: async (
    projectId: string,
    vendorOrgId: string,
  ): Promise<PoPiAgreementWithVendorRow | undefined> => {
    const rows = await db.orm
      .select({ ...getTableColumns(poPiAgreements), vendorOrgName: organizations.name })
      .from(poPiAgreements)
      .innerJoin(organizations, eq(organizations.id, poPiAgreements.vendorOrgId))
      .where(
        and(
          eq(poPiAgreements.projectId, projectId),
          eq(poPiAgreements.vendorOrgId, vendorOrgId),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /** The project's most-recent agreement (any status), joined to the vendor org name — the
   *  customer's per-project view. Scoped by the customer org. */
  findLatestRenderableByProject: async (
    customerOrgId: string,
    projectId: string,
  ): Promise<PoPiAgreementWithVendorRow | undefined> => {
    const rows = await db.orm
      .select({ ...getTableColumns(poPiAgreements), vendorOrgName: organizations.name })
      .from(poPiAgreements)
      .innerJoin(organizations, eq(organizations.id, poPiAgreements.vendorOrgId))
      .where(
        and(
          eq(poPiAgreements.projectId, projectId),
          eq(poPiAgreements.customerOrgId, customerOrgId),
        ),
      )
      .orderBy(desc(poPiAgreements.updatedAt), desc(poPiAgreements.id))
      .limit(1);
    return rows[0];
  },

  /**
   * Issue a PO: insert `po_issued`, or RESET an existing terminal row for the pair (a prior
   * reject/cancel) back to `po_issued` — clearing every responder/PI field and stamping a fresh
   * `po_issued_at`, so the prior attempt isn't mistaken for the new one. The service guarantees no
   * other active agreement exists before calling this.
   */
  issuePo: async (input: {
    projectId: string;
    customerOrgId: string;
    vendorOrgId: string;
    membershipId: string;
  }): Promise<PoPiAgreementRow> => {
    const now = new Date();
    const [row] = await db.orm
      .insert(poPiAgreements)
      .values({
        projectId: input.projectId,
        customerOrgId: input.customerOrgId,
        vendorOrgId: input.vendorOrgId,
        status: 'po_issued',
        issuedByMembershipId: input.membershipId,
        poIssuedAt: now,
      })
      .onConflictDoUpdate({
        target: [poPiAgreements.projectId, poPiAgreements.vendorOrgId],
        set: {
          status: 'po_issued',
          issuedByMembershipId: input.membershipId,
          poIssuedAt: now,
          // Reset the prior attempt.
          poRespondedByMembershipId: null,
          poRespondedAt: null,
          piIssuedByMembershipId: null,
          piIssuedAt: null,
          piRespondedByMembershipId: null,
          piRespondedAt: null,
          poRejectionNote: null,
          piRejectionNote: null,
          poDocumentKey: null,
          piDocumentKey: null,
          updatedAt: now,
        },
      })
      .returning();
    return row;
  },

  /** Vendor accepts the PO (`po_issued → po_accepted`). Undefined if not in `po_issued`. */
  acceptPo: async (
    id: string,
    membershipId: string,
  ): Promise<PoPiAgreementRow | undefined> => {
    const [row] = await db.orm
      .update(poPiAgreements)
      .set({
        status: 'po_accepted',
        poRespondedByMembershipId: membershipId,
        poRespondedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(poPiAgreements.id, id), eq(poPiAgreements.status, 'po_issued')))
      .returning();
    return row;
  },

  /** Vendor rejects the PO (`po_issued → po_rejected`) with a reason. Terminal; the customer
   *  re-selects. Undefined if not in `po_issued`. */
  rejectPo: async (
    id: string,
    membershipId: string,
    note: string,
  ): Promise<PoPiAgreementRow | undefined> => {
    const [row] = await db.orm
      .update(poPiAgreements)
      .set({
        status: 'po_rejected',
        poRespondedByMembershipId: membershipId,
        poRespondedAt: new Date(),
        poRejectionNote: note,
        updatedAt: new Date(),
      })
      .where(and(eq(poPiAgreements.id, id), eq(poPiAgreements.status, 'po_issued')))
      .returning();
    return row;
  },

  /** Vendor issues the PI (`po_accepted → pi_issued`). Undefined if not in `po_accepted`. */
  issuePi: async (
    id: string,
    membershipId: string,
  ): Promise<PoPiAgreementRow | undefined> => {
    const [row] = await db.orm
      .update(poPiAgreements)
      .set({
        status: 'pi_issued',
        piIssuedByMembershipId: membershipId,
        piIssuedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(poPiAgreements.id, id), eq(poPiAgreements.status, 'po_accepted')))
      .returning();
    return row;
  },

  /**
   * Customer accepts the PI (`pi_issued → pi_accepted`) — the deal is set. In the SAME transaction
   * the vendor's RFQ recipient is flipped to `accepted` (the one place that status is set).
   * Undefined if not in `pi_issued`.
   */
  acceptPi: async (
    id: string,
    membershipId: string,
  ): Promise<PoPiAgreementRow | undefined> =>
    db.transaction(async (tx) => {
      const [row] = await tx.orm
        .update(poPiAgreements)
        .set({
          status: 'pi_accepted',
          piRespondedByMembershipId: membershipId,
          piRespondedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(and(eq(poPiAgreements.id, id), eq(poPiAgreements.status, 'pi_issued')))
        .returning();
      if (!row) return undefined;
      await syncAcceptedRecipient(tx, row.projectId, null, row.vendorOrgId);
      return row;
    }),

  /** Customer rejects the PI (`pi_issued → pi_rejected`) with a reason. Terminal; the customer
   *  re-selects. Undefined if not in `pi_issued`. */
  rejectPi: async (
    id: string,
    membershipId: string,
    note: string,
  ): Promise<PoPiAgreementRow | undefined> => {
    const [row] = await db.orm
      .update(poPiAgreements)
      .set({
        status: 'pi_rejected',
        piRespondedByMembershipId: membershipId,
        piRespondedAt: new Date(),
        piRejectionNote: note,
        updatedAt: new Date(),
      })
      .where(and(eq(poPiAgreements.id, id), eq(poPiAgreements.status, 'pi_issued')))
      .returning();
    return row;
  },

  /** The VENDOR's paginated list: agreements (POs) issued to this vendor, counterparty = the
   *  customer org. Optional status + name/description search. Newest first by default. */
  listForVendor: async (
    vendorOrgId: string,
    opts: {
      status?: PoPiStatus;
      search?: string;
      sort: 'asc' | 'desc';
      limit: number;
      offset: number;
    },
  ): Promise<{ rows: PoPiListRow[]; total: number }> =>
    listAgreements(db, {
      scopeColumn: poPiAgreements.vendorOrgId,
      scopeId: vendorOrgId,
      counterpartyOrgIdCol: projects.orgId, // the customer org
      ...opts,
    }),

  /** The CUSTOMER's paginated list: all their agreements, counterparty = the vendor org. */
  listForCustomer: async (
    customerOrgId: string,
    opts: {
      status?: PoPiStatus;
      search?: string;
      sort: 'asc' | 'desc';
      limit: number;
      offset: number;
    },
  ): Promise<{ rows: PoPiListRow[]; total: number }> =>
    listAgreements(db, {
      scopeColumn: poPiAgreements.customerOrgId,
      scopeId: customerOrgId,
      counterpartyOrgIdCol: poPiAgreements.vendorOrgId, // the vendor org
      ...opts,
    }),
});

/** Shared list query for both sides — differs only in which column scopes the caller and which org
 *  is the counterparty (customer sees the vendor, vendor sees the customer). */
const listAgreements = async (
  db: DbClient,
  opts: {
    scopeColumn: typeof poPiAgreements.vendorOrgId | typeof poPiAgreements.customerOrgId;
    scopeId: string;
    counterpartyOrgIdCol: typeof projects.orgId | typeof poPiAgreements.vendorOrgId;
    status?: PoPiStatus;
    search?: string;
    sort: 'asc' | 'desc';
    limit: number;
    offset: number;
  },
): Promise<{ rows: PoPiListRow[]; total: number }> => {
  const dir = opts.sort === 'asc' ? asc : desc;
  const scope = and(
    eq(opts.scopeColumn, opts.scopeId),
    opts.status ? eq(poPiAgreements.status, opts.status) : undefined,
    opts.search
      ? sql`(${projectName} ILIKE ${likePattern(opts.search)} OR ${projectDescription} ILIKE ${likePattern(opts.search)})`
      : undefined,
  );

  const [rows, [{ total }]] = await Promise.all([
    db.orm
      .select({
        id: poPiAgreements.id,
        status: poPiAgreements.status,
        projectId: projects.id,
        projectType: projects.type,
        projectName,
        counterpartyOrgId: organizations.id,
        counterpartyOrgName: organizations.name,
        createdAt: poPiAgreements.createdAt,
        updatedAt: poPiAgreements.updatedAt,
      })
      .from(poPiAgreements)
      .innerJoin(projects, eq(projects.id, poPiAgreements.projectId))
      .leftJoin(csProjects, eq(csProjects.id, projects.id))
      .leftJoin(assemblyProjects, eq(assemblyProjects.id, projects.id))
      .leftJoin(fabProjects, eq(fabProjects.id, projects.id))
      .innerJoin(organizations, eq(organizations.id, opts.counterpartyOrgIdCol))
      .where(scope)
      .orderBy(dir(poPiAgreements.updatedAt), dir(poPiAgreements.id))
      .limit(opts.limit)
      .offset(opts.offset),
    db.orm
      .select({ total: sql<number>`count(*)::int` })
      .from(poPiAgreements)
      .innerJoin(projects, eq(projects.id, poPiAgreements.projectId))
      .leftJoin(csProjects, eq(csProjects.id, projects.id))
      .leftJoin(assemblyProjects, eq(assemblyProjects.id, projects.id))
      .leftJoin(fabProjects, eq(fabProjects.id, projects.id))
      .where(scope),
  ]);
  return { rows: rows as PoPiListRow[], total };
};

export type PoPiRepository = ReturnType<typeof createPoPiRepository>;
