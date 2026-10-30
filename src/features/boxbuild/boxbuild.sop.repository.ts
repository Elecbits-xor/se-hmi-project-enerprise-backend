import { and, asc, desc, eq, getTableColumns, isNotNull, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbClient } from '../../db/client.js';
import {
  boxbuildAssemblySopEvents,
  boxbuildAssemblySops,
  boxbuildProjects,
  memberships,
  organizations,
  users,
  type BoxBuildAssemblySopRow,
  type NewBoxBuildAssemblySop,
  type NewBoxBuildAssemblySopEvent,
} from '../../db/schema/index.js';
import type { AssemblySopDocument } from './boxbuild.sop.schema.js';

/** An SOP row without either document — what a write locks, checks and returns. */
export type AssemblySopHeader = Omit<BoxBuildAssemblySopRow, 'data' | 'issuedData'>;

/** The vendor's view: the working copy whole, with the names of who last saved and who issued
 *  it (via membership -> user). Never the issued document — the vendor has the working one. */
export type AssemblySopView = Omit<BoxBuildAssemblySopRow, 'issuedData'> & {
  updatedByName: string | null;
  issuedByName: string | null;
};

/** One vendor's ISSUED copy, as the customer reads it. Holds no working-copy column at all. */
export type IssuedAssemblySopRow = {
  id: string;
  vendorOrgId: string;
  vendorOrgName: string;
  issuedTitle: string;
  issuedRevision: number;
  issuedAt: Date;
  issuedData: AssemblySopDocument;
};

/** What a save writes over the working copy. The issued copy is not in it: a save never
 *  touches what the customer has. */
export type AssemblySopSave = Pick<
  NewBoxBuildAssemblySop,
  'title' | 'docCode' | 'revision' | 'data' | 'updatedByMembershipId' | 'updatedAt'
>;

export type NewAssemblySopEvent = Omit<NewBoxBuildAssemblySopEvent, 'id' | 'createdAt'>;

// Both people an SOP names are memberships -> users, so each join needs its own alias.
const updater = alias(memberships, 'sop_updater');
const updaterUser = alias(users, 'sop_updater_user');
const issuer = alias(memberships, 'sop_issuer');
const issuerUser = alias(users, 'sop_issuer_user');

/**
 * Box build assembly SOP data access — the only place the SOP tables are touched. Vendor reads
 * and writes are scoped by (project, VENDOR org): an SOP is that vendor's own document, and
 * another vendor's on the same project resolves to nothing. The customer read is scoped by the
 * CUSTOMER org that owns the project and selects the issued columns only, so a working copy
 * cannot reach a customer through it. The service has already passed the project's gate.
 */
export const createBoxBuildSopRepository = (db: DbClient) => {
  const sops = boxbuildAssemblySops;
  const scope = (projectId: string, vendorOrgId: string) =>
    and(eq(sops.projectId, projectId), eq(sops.vendorOrgId, vendorOrgId));

  const {
    data: _data,
    issuedData: _issuedData,
    ...headerColumns
  } = getTableColumns(sops);
  const { issuedData: _issued, ...workingColumns } = getTableColumns(sops);

  return {
    /** The SOP whole, with names. Undefined when this org has none on the project. */
    findSop: async (
      projectId: string,
      vendorOrgId: string,
    ): Promise<AssemblySopView | undefined> => {
      const rows = await db.orm
        .select({
          ...workingColumns,
          // The full name only, never the email.
          updatedByName: updaterUser.fullName,
          issuedByName: issuerUser.fullName,
        })
        .from(sops)
        .leftJoin(updater, eq(updater.id, sops.updatedByMembershipId))
        .leftJoin(updaterUser, eq(updaterUser.id, updater.userId))
        .leftJoin(issuer, eq(issuer.id, sops.issuedByMembershipId))
        .leftJoin(issuerUser, eq(issuerUser.id, issuer.userId))
        .where(scope(projectId, vendorOrgId))
        .limit(1);
      return rows[0];
    },

    /**
     * Lock the org's SOP on the project for a change and return it as it stands under the lock,
     * without its documents (no write needs to read them). Every write takes this first, so two
     * saves, or a save and an issue, cannot both pass their check on the same state. Must run
     * inside a transaction, or the lock is released as it is taken.
     */
    lockSop: async (
      projectId: string,
      vendorOrgId: string,
    ): Promise<AssemblySopHeader | undefined> => {
      const rows = await db.orm
        .select(headerColumns)
        .from(sops)
        .where(scope(projectId, vendorOrgId))
        .for('update');
      return rows[0];
    },

    /**
     * Create the org's SOP on the project. Undefined when one already exists — a concurrent
     * first save that committed first — rather than a unique-violation 500: the unique
     * (project, vendor org) makes the second insert a no-op the caller can follow up.
     */
    insertSop: async (
      values: NewBoxBuildAssemblySop,
    ): Promise<AssemblySopHeader | undefined> => {
      const [row] = await db.orm
        .insert(sops)
        .values(values)
        .onConflictDoNothing({ target: [sops.projectId, sops.vendorOrgId] })
        .returning(headerColumns);
      return row;
    },

    /** Replace the working copy of an SOP the caller has locked. */
    saveSop: async (
      sopId: string,
      values: AssemblySopSave,
    ): Promise<AssemblySopHeader | undefined> => {
      const [row] = await db.orm
        .update(sops)
        .set(values)
        .where(eq(sops.id, sopId))
        .returning(headerColumns);
      return row;
    },

    /**
     * Issue the working copy as it stands: copied across in SQL, title included, so the
     * document is not shipped to the server and back to copy it. The caller holds the lock, so
     * what is copied is exactly the revision it checked.
     */
    issueSop: async (
      sopId: string,
      issue: { issuedAt: Date; issuedByMembershipId: string },
    ): Promise<AssemblySopHeader | undefined> => {
      const [row] = await db.orm
        .update(sops)
        .set({
          issuedTitle: sql`${sops.title}`,
          issuedData: sql`${sops.data}`,
          issuedRevision: sql`${sops.revision}`,
          issuedAt: issue.issuedAt,
          issuedByMembershipId: issue.issuedByMembershipId,
        })
        .where(eq(sops.id, sopId))
        .returning(headerColumns);
      return row;
    },

    /** Take the issued copy back from the customer. The working copy is untouched. */
    withdrawSop: async (sopId: string): Promise<AssemblySopHeader | undefined> => {
      const [row] = await db.orm
        .update(sops)
        .set({
          issuedTitle: null,
          issuedData: null,
          issuedRevision: null,
          issuedAt: null,
          issuedByMembershipId: null,
        })
        .where(eq(sops.id, sopId))
        .returning(headerColumns);
      return row;
    },

    deleteSop: async (sopId: string): Promise<void> => {
      await db.orm.delete(sops).where(eq(sops.id, sopId));
    },

    insertEvent: async (event: NewAssemblySopEvent): Promise<void> => {
      await db.orm.insert(boxbuildAssemblySopEvents).values(event);
    },

    /**
     * Every vendor's ISSUED SOP on the customer's project, newest issue first. Scoped by the
     * customer org through the project, and selecting the issued columns only: the working copy
     * and anything saved since the issue are not in the result to leak.
     */
    listIssued: async (
      customerOrgId: string,
      projectId: string,
    ): Promise<IssuedAssemblySopRow[]> => {
      const rows = await db.orm
        .select({
          id: sops.id,
          vendorOrgId: sops.vendorOrgId,
          vendorOrgName: organizations.name,
          issuedTitle: sops.issuedTitle,
          issuedRevision: sops.issuedRevision,
          issuedAt: sops.issuedAt,
          issuedData: sops.issuedData,
        })
        .from(sops)
        .innerJoin(
          boxbuildProjects,
          and(
            eq(boxbuildProjects.id, sops.projectId),
            eq(boxbuildProjects.orgId, customerOrgId),
          ),
        )
        .innerJoin(organizations, eq(organizations.id, sops.vendorOrgId))
        .where(and(eq(sops.projectId, projectId), isNotNull(sops.issuedData)))
        .orderBy(desc(sops.issuedAt), asc(sops.id));
      // The issued columns are set and cleared together (a CHECK constraint), so this drops
      // nothing; it is what tells the type system the issued copy is whole.
      return rows.flatMap(
        ({ issuedTitle, issuedRevision, issuedAt, issuedData, ...row }) =>
          issuedTitle !== null &&
          issuedRevision !== null &&
          issuedAt !== null &&
          issuedData !== null
            ? [{ ...row, issuedTitle, issuedRevision, issuedAt, issuedData }]
            : [],
      );
    },
  };
};

export type BoxBuildSopRepository = ReturnType<typeof createBoxBuildSopRepository>;
