import { and, asc, desc, eq, getTableColumns, isNotNull, max, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbClient } from '../../db/client.js';
import {
  boxbuildClientQuoteEvents,
  boxbuildClientQuotes,
  boxbuildProjects,
  memberships,
  organizations,
  users,
  type BoxBuildClientQuoteRow,
  type NewBoxBuildClientQuote,
  type NewBoxBuildClientQuoteEvent,
} from '../../db/schema/index.js';
import type { ClientQuoteDocument } from './boxbuild.clientQuote.schema.js';

/** A client quote row without either document — what a write locks, checks and returns. */
export type ClientQuoteHeader = Omit<BoxBuildClientQuoteRow, 'data' | 'publishedData'>;

/** The vendor's view: the working copy whole, with the names of who last saved, approved and
 *  published it (via membership -> user). Never the published document — the vendor has the
 *  working one. */
export type ClientQuoteView = Omit<BoxBuildClientQuoteRow, 'publishedData'> & {
  updatedByName: string | null;
  approvedByName: string | null;
  publishedByName: string | null;
};

/** One vendor's PUBLISHED copy, as the customer reads it. Holds no working-copy column at all. */
export type PublishedClientQuoteRow = {
  id: string;
  vendorOrgId: string;
  vendorOrgName: string;
  publishedTitle: string;
  publishedRevision: number;
  publishedAt: Date;
  publishedData: ClientQuoteDocument;
};

/** What a save writes over the working copy: the document, a new revision, and the approval
 *  cleared. The published copy is not in it: a save never touches what the customer has. */
export type ClientQuoteSave = Pick<
  NewBoxBuildClientQuote,
  | 'title'
  | 'stage'
  | 'revision'
  | 'data'
  | 'approvedRevision'
  | 'approvedByMembershipId'
  | 'approvedAt'
  | 'updatedByMembershipId'
  | 'updatedAt'
>;

export type NewClientQuoteEvent = Omit<NewBoxBuildClientQuoteEvent, 'id' | 'createdAt'>;

// The three people a quote names are memberships -> users, so each join needs its own alias.
const updater = alias(memberships, 'client_quote_updater');
const updaterUser = alias(users, 'client_quote_updater_user');
const approver = alias(memberships, 'client_quote_approver');
const approverUser = alias(users, 'client_quote_approver_user');
const publisher = alias(memberships, 'client_quote_publisher');
const publisherUser = alias(users, 'client_quote_publisher_user');

/**
 * Box build client quote data access — the only place the client quote tables are touched. Vendor
 * reads and writes are scoped by (project, VENDOR org): a quote is that vendor's own document, and
 * another vendor's on the same project resolves to nothing. The customer read is scoped by the
 * CUSTOMER org that owns the project and selects the published columns only, so a working copy
 * cannot reach a customer through it. The service has already passed the project's gate.
 */
export const createBoxBuildClientQuoteRepository = (db: DbClient) => {
  const quotes = boxbuildClientQuotes;
  const scope = (projectId: string, vendorOrgId: string) =>
    and(eq(quotes.projectId, projectId), eq(quotes.vendorOrgId, vendorOrgId));

  const {
    data: _data,
    publishedData: _publishedData,
    ...headerColumns
  } = getTableColumns(quotes);
  const { publishedData: _published, ...workingColumns } = getTableColumns(quotes);

  return {
    /** The quote whole, with names. Undefined when this org has none on the project. */
    findQuote: async (
      projectId: string,
      vendorOrgId: string,
    ): Promise<ClientQuoteView | undefined> => {
      const rows = await db.orm
        .select({
          ...workingColumns,
          // The full name only, never the email.
          updatedByName: updaterUser.fullName,
          approvedByName: approverUser.fullName,
          publishedByName: publisherUser.fullName,
        })
        .from(quotes)
        .leftJoin(updater, eq(updater.id, quotes.updatedByMembershipId))
        .leftJoin(updaterUser, eq(updaterUser.id, updater.userId))
        .leftJoin(approver, eq(approver.id, quotes.approvedByMembershipId))
        .leftJoin(approverUser, eq(approverUser.id, approver.userId))
        .leftJoin(publisher, eq(publisher.id, quotes.publishedByMembershipId))
        .leftJoin(publisherUser, eq(publisherUser.id, publisher.userId))
        .where(scope(projectId, vendorOrgId))
        .limit(1);
      return rows[0];
    },

    /**
     * Lock the org's quote on the project for a change and return it as it stands under the lock,
     * without its documents (no write needs to read them). Every write takes this first, so a save
     * and an approve, or an approve and a publish, cannot both pass their check on the same state.
     * Must run inside a transaction, or the lock is released as it is taken.
     */
    lockQuote: async (
      projectId: string,
      vendorOrgId: string,
    ): Promise<ClientQuoteHeader | undefined> => {
      const rows = await db.orm
        .select(headerColumns)
        .from(quotes)
        .where(scope(projectId, vendorOrgId))
        .for('update');
      return rows[0];
    },

    /**
     * Create the org's quote on the project. Undefined when one already exists — a concurrent
     * first save that committed first — rather than a unique-violation 500: the unique
     * (project, vendor org) makes the second insert a no-op the caller can follow up.
     */
    insertQuote: async (
      values: NewBoxBuildClientQuote,
    ): Promise<ClientQuoteHeader | undefined> => {
      const [row] = await db.orm
        .insert(quotes)
        .values(values)
        .onConflictDoNothing({ target: [quotes.projectId, quotes.vendorOrgId] })
        .returning(headerColumns);
      return row;
    },

    /** Replace the working copy of a quote the caller has locked. */
    saveQuote: async (
      quoteId: string,
      values: ClientQuoteSave,
    ): Promise<ClientQuoteHeader | undefined> => {
      const [row] = await db.orm
        .update(quotes)
        .set(values)
        .where(eq(quotes.id, quoteId))
        .returning(headerColumns);
      return row;
    },

    /** Approve the working copy at the revision it stands at; the caller holds the lock and has
     *  checked that revision is the one reviewed. */
    approveQuote: async (
      quoteId: string,
      approval: { approvedAt: Date; approvedByMembershipId: string },
    ): Promise<ClientQuoteHeader | undefined> => {
      const [row] = await db.orm
        .update(quotes)
        .set({
          stage: 'approved',
          approvedRevision: sql`${quotes.revision}`,
          approvedAt: approval.approvedAt,
          approvedByMembershipId: approval.approvedByMembershipId,
        })
        .where(eq(quotes.id, quoteId))
        .returning(headerColumns);
      return row;
    },

    /**
     * Publish the working copy as it stands: copied across in SQL, title included, so the
     * document is not shipped to the server and back to copy it. The caller holds the lock, so
     * what is copied is exactly the approved revision it checked.
     */
    publishQuote: async (
      quoteId: string,
      publish: { publishedAt: Date; publishedByMembershipId: string },
    ): Promise<ClientQuoteHeader | undefined> => {
      const [row] = await db.orm
        .update(quotes)
        .set({
          publishedTitle: sql`${quotes.title}`,
          publishedData: sql`${quotes.data}`,
          publishedRevision: sql`${quotes.revision}`,
          publishedAt: publish.publishedAt,
          publishedByMembershipId: publish.publishedByMembershipId,
        })
        .where(eq(quotes.id, quoteId))
        .returning(headerColumns);
      return row;
    },

    /** Take the published copy back from the customer. The working copy is untouched. */
    withdrawQuote: async (quoteId: string): Promise<ClientQuoteHeader | undefined> => {
      const [row] = await db.orm
        .update(quotes)
        .set({
          publishedTitle: null,
          publishedData: null,
          publishedRevision: null,
          publishedAt: null,
          publishedByMembershipId: null,
        })
        .where(eq(quotes.id, quoteId))
        .returning(headerColumns);
      return row;
    },

    deleteQuote: async (quoteId: string): Promise<void> => {
      await db.orm.delete(quotes).where(eq(quotes.id, quoteId));
    },

    insertEvent: async (event: NewClientQuoteEvent): Promise<void> => {
      await db.orm.insert(boxbuildClientQuoteEvents).values(event);
    },

    /**
     * The highest revision any quote of this org on the project ever reached, from the history,
     * which outlives a deleted quote; 0 when there has been none. A quote created after a delete
     * continues from it, so a revision number never names two different tables.
     */
    lastRevision: async (projectId: string, vendorOrgId: string): Promise<number> => {
      const events = boxbuildClientQuoteEvents;
      const [row] = await db.orm
        .select({ revision: max(events.revision) })
        .from(events)
        .where(and(eq(events.projectId, projectId), eq(events.vendorOrgId, vendorOrgId)));
      return row?.revision ?? 0;
    },

    /**
     * Every vendor's PUBLISHED quote on the customer's project, newest publish first. Scoped by
     * the customer org through the project, and selecting the published columns only: the working
     * copy and anything saved since the publish are not in the result to leak.
     */
    listPublished: async (
      customerOrgId: string,
      projectId: string,
    ): Promise<PublishedClientQuoteRow[]> => {
      const rows = await db.orm
        .select({
          id: quotes.id,
          vendorOrgId: quotes.vendorOrgId,
          vendorOrgName: organizations.name,
          publishedTitle: quotes.publishedTitle,
          publishedRevision: quotes.publishedRevision,
          publishedAt: quotes.publishedAt,
          publishedData: quotes.publishedData,
        })
        .from(quotes)
        .innerJoin(
          boxbuildProjects,
          and(
            eq(boxbuildProjects.id, quotes.projectId),
            eq(boxbuildProjects.orgId, customerOrgId),
          ),
        )
        .innerJoin(organizations, eq(organizations.id, quotes.vendorOrgId))
        .where(and(eq(quotes.projectId, projectId), isNotNull(quotes.publishedData)))
        .orderBy(desc(quotes.publishedAt), asc(quotes.id));
      // The published columns are set and cleared together (a CHECK constraint), so this drops
      // nothing; it is what tells the type system the published copy is whole.
      return rows.flatMap(
        ({ publishedTitle, publishedRevision, publishedAt, publishedData, ...row }) =>
          publishedTitle !== null &&
          publishedRevision !== null &&
          publishedAt !== null &&
          publishedData !== null
            ? [{ ...row, publishedTitle, publishedRevision, publishedAt, publishedData }]
            : [],
      );
    },
  };
};

export type BoxBuildClientQuoteRepository = ReturnType<
  typeof createBoxBuildClientQuoteRepository
>;
