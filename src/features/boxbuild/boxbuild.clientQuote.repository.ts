import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  inArray,
  isNotNull,
  isNull,
  max,
  sql,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbClient } from '../../db/client.js';
import {
  boxbuildClientQuoteEvents,
  boxbuildClientQuotePublications,
  boxbuildClientQuotes,
  boxbuildProjects,
  memberships,
  organizations,
  users,
  type BoxBuildClientQuoteRow,
  type NewBoxBuildClientQuote,
  type NewBoxBuildClientQuoteEvent,
  type NewBoxBuildClientQuotePublication,
} from '../../db/schema/index.js';
import type { AnyClientQuoteDocument } from './boxbuild.clientQuote.schema.js';

/** A client quote row without either document — what a write locks, checks and returns. */
export type ClientQuoteHeader = Omit<BoxBuildClientQuoteRow, 'data' | 'publishedData'>;

/** The customer's feedback on a quote as stored, with the name of who saved it last. */
export type ClientQuoteFeedbackColumns = Pick<
  BoxBuildClientQuoteRow,
  | 'customerFeedback'
  | 'customerFeedbackRevision'
  | 'customerFeedbackVersion'
  | 'customerFeedbackByMembershipId'
  | 'customerFeedbackAt'
> & { customerFeedbackByName: string | null };

/** The vendor's view: the working copy whole, with the names of who last saved, approved and
 *  published it and who last saved the customer's feedback (via membership -> user). Never the
 *  published document — the vendor has the working one. */
export type ClientQuoteView = Omit<BoxBuildClientQuoteRow, 'publishedData'> & {
  updatedByName: string | null;
  approvedByName: string | null;
  publishedByName: string | null;
  customerFeedbackByName: string | null;
  // The live publication's number as the customer counts it; null while nothing is published.
  publishedRevisionNo: number | null;
};

/** One vendor's PUBLISHED copy, as the customer reads it, with the customer's own feedback on
 *  it. Holds no working-copy column at all. */
export type PublishedClientQuoteRow = ClientQuoteFeedbackColumns & {
  id: string;
  vendorOrgId: string;
  vendorOrgName: string;
  publishedTitle: string;
  publishedRevision: number;
  publishedAt: Date;
  publishedData: AnyClientQuoteDocument;
  // The live publication's number; null only if the publication rows were ever out of step.
  revisionNo: number | null;
};

/** One published revision of a quote, as the customer's history lists it. */
export type ClientQuoteHistoryRow = {
  quoteId: string;
  revisionNo: number;
  title: string;
  publishedAt: Date;
  supersededAt: Date | null;
};

/** One published revision as the customer reads it back, with both feedbacks it may show: the
 *  one kept on the publication when it was superseded, and the quote's live one. */
export type PublishedRevisionRow = Omit<ClientQuoteHistoryRow, 'quoteId'> & {
  data: AnyClientQuoteDocument;
  archivedFeedback: ClientQuoteFeedbackColumns;
  liveFeedback: ClientQuoteFeedbackColumns;
};

/** The live publication of a quote, as a publish checks it. */
export type LivePublication = { id: string; revisionNo: number; sourceRevision: number };

/** What a new publication is written with; its document is copied from the quote in SQL. */
export type NewClientQuotePublication = Omit<
  NewBoxBuildClientQuotePublication,
  'id' | 'data' | 'createdAt'
>;

/** The customer's feedback as it stood when its revision was superseded. */
export type ArchivedClientQuoteFeedback = Pick<
  BoxBuildClientQuoteRow,
  | 'customerFeedback'
  | 'customerFeedbackRevision'
  | 'customerFeedbackVersion'
  | 'customerFeedbackByMembershipId'
  | 'customerFeedbackAt'
>;

/** A published quote the customer is saving feedback on, locked: what the save checks. */
export type FeedbackTarget = {
  id: string;
  projectId: string;
  vendorOrgId: string;
  publishedRevision: number;
  publishedData: AnyClientQuoteDocument;
  customerFeedbackVersion: number;
  // Whether live feedback is stored; it is set and cleared with the feedback (a CHECK constraint).
  customerFeedbackAt: Date | null;
};

/** What a feedback save writes: the rows, the published revision they speak of, the next version,
 *  who and when. Nothing of the vendor's working or published copy. */
export type ClientQuoteFeedbackSave = Required<
  Pick<
    NewBoxBuildClientQuote,
    | 'customerFeedback'
    | 'customerFeedbackRevision'
    | 'customerFeedbackVersion'
    | 'customerFeedbackByMembershipId'
    | 'customerFeedbackAt'
  >
>;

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
const feedbackAuthor = alias(memberships, 'client_quote_feedback_author');
const feedbackAuthorUser = alias(users, 'client_quote_feedback_author_user');
const archivedAuthor = alias(memberships, 'client_quote_archived_feedback_author');
const archivedAuthorUser = alias(users, 'client_quote_archived_feedback_author_user');
// The quote's live publication, joined beside the quote row.
const livePublication = alias(
  boxbuildClientQuotePublications,
  'client_quote_live_publication',
);
const liveOn = (quoteId: typeof boxbuildClientQuotes.id) =>
  and(
    eq(livePublication.quoteId, quoteId),
    isNull(livePublication.supersededAt),
    isNull(livePublication.withdrawnAt),
  );

/**
 * Box build client quote data access — the only place the client quote tables are touched. Vendor
 * reads and writes are scoped by (project, VENDOR org): a quote is that vendor's own document, and
 * another vendor's on the same project resolves to nothing. The customer read and the customer's
 * feedback save are scoped by the CUSTOMER org that owns the project and touch the published and
 * feedback columns only, so a working copy cannot reach a customer through them. The service has
 * already passed the project's gate. The publications are the quote's: every write to them runs
 * under the quote row's lock, and every customer read of them is scoped as the quote's is.
 */
export const createBoxBuildClientQuoteRepository = (db: DbClient) => {
  const quotes = boxbuildClientQuotes;
  const publications = boxbuildClientQuotePublications;
  const scope = (projectId: string, vendorOrgId: string) =>
    and(eq(quotes.projectId, projectId), eq(quotes.vendorOrgId, vendorOrgId));

  const {
    data: _data,
    publishedData: _publishedData,
    ...headerColumns
  } = getTableColumns(quotes);
  const { publishedData: _published, ...workingColumns } = getTableColumns(quotes);
  const feedbackColumns = {
    customerFeedback: quotes.customerFeedback,
    customerFeedbackRevision: quotes.customerFeedbackRevision,
    customerFeedbackVersion: quotes.customerFeedbackVersion,
    customerFeedbackByMembershipId: quotes.customerFeedbackByMembershipId,
    customerFeedbackAt: quotes.customerFeedbackAt,
    // The full name only, never the email.
    customerFeedbackByName: feedbackAuthorUser.fullName,
  };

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
          customerFeedbackByName: feedbackAuthorUser.fullName,
          publishedRevisionNo: livePublication.revisionNo,
        })
        .from(quotes)
        .leftJoin(updater, eq(updater.id, quotes.updatedByMembershipId))
        .leftJoin(updaterUser, eq(updaterUser.id, updater.userId))
        .leftJoin(approver, eq(approver.id, quotes.approvedByMembershipId))
        .leftJoin(approverUser, eq(approverUser.id, approver.userId))
        .leftJoin(publisher, eq(publisher.id, quotes.publishedByMembershipId))
        .leftJoin(publisherUser, eq(publisherUser.id, publisher.userId))
        .leftJoin(
          feedbackAuthor,
          eq(feedbackAuthor.id, quotes.customerFeedbackByMembershipId),
        )
        .leftJoin(feedbackAuthorUser, eq(feedbackAuthorUser.id, feedbackAuthor.userId))
        .leftJoin(livePublication, liveOn(quotes.id))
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
          ...feedbackColumns,
          revisionNo: livePublication.revisionNo,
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
        .leftJoin(
          feedbackAuthor,
          eq(feedbackAuthor.id, quotes.customerFeedbackByMembershipId),
        )
        .leftJoin(feedbackAuthorUser, eq(feedbackAuthorUser.id, feedbackAuthor.userId))
        .leftJoin(livePublication, liveOn(quotes.id))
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

    /**
     * Lock a quote for the customer's feedback save and return what the save checks: only a quote
     * published on this project, which this customer org owns — any other id, a withdrawn quote
     * and another org's project all resolve to nothing. Only the quote row is locked, not the
     * project. Must run inside a transaction, or the lock is released as it is taken.
     */
    lockPublishedForCustomer: async (
      customerOrgId: string,
      projectId: string,
      quoteId: string,
    ): Promise<FeedbackTarget | undefined> => {
      const [row] = await db.orm
        .select({
          id: quotes.id,
          projectId: quotes.projectId,
          vendorOrgId: quotes.vendorOrgId,
          publishedRevision: quotes.publishedRevision,
          publishedData: quotes.publishedData,
          customerFeedbackVersion: quotes.customerFeedbackVersion,
          customerFeedbackAt: quotes.customerFeedbackAt,
        })
        .from(quotes)
        .innerJoin(
          boxbuildProjects,
          and(
            eq(boxbuildProjects.id, quotes.projectId),
            eq(boxbuildProjects.orgId, customerOrgId),
          ),
        )
        .where(
          and(
            eq(quotes.id, quoteId),
            eq(quotes.projectId, projectId),
            isNotNull(quotes.publishedData),
          ),
        )
        .for('update', { of: quotes });
      // Published whole or not at all (a CHECK constraint): this only narrows the type.
      if (!row || row.publishedRevision === null || row.publishedData === null)
        return undefined;
      return {
        ...row,
        publishedRevision: row.publishedRevision,
        publishedData: row.publishedData,
      };
    },

    /** Store the customer's feedback on a quote the caller has locked. */
    saveFeedback: async (
      quoteId: string,
      values: ClientQuoteFeedbackSave,
    ): Promise<void> => {
      await db.orm.update(quotes).set(values).where(eq(quotes.id, quoteId));
    },

    /** The customer's feedback on a quote as it now stands, with who saved it. */
    findFeedback: async (
      quoteId: string,
    ): Promise<ClientQuoteFeedbackColumns | undefined> => {
      const [row] = await db.orm
        .select(feedbackColumns)
        .from(quotes)
        .leftJoin(
          feedbackAuthor,
          eq(feedbackAuthor.id, quotes.customerFeedbackByMembershipId),
        )
        .leftJoin(feedbackAuthorUser, eq(feedbackAuthorUser.id, feedbackAuthor.userId))
        .where(eq(quotes.id, quoteId))
        .limit(1);
      return row;
    },

    /** The quote's live publication: the newest neither superseded nor withdrawn. Undefined while
     *  nothing is published. The caller holds the quote's lock. */
    findLivePublication: async (
      quoteId: string,
    ): Promise<LivePublication | undefined> => {
      const [row] = await db.orm
        .select({
          id: publications.id,
          revisionNo: publications.revisionNo,
          sourceRevision: publications.sourceRevision,
        })
        .from(publications)
        .where(
          and(
            eq(publications.quoteId, quoteId),
            isNull(publications.supersededAt),
            isNull(publications.withdrawnAt),
          ),
        )
        .orderBy(desc(publications.revisionNo))
        .limit(1);
      return row;
    },

    /** The highest number the quote's publications have reached; 0 before the first. */
    lastPublicationNo: async (quoteId: string): Promise<number> => {
      const [row] = await db.orm
        .select({ revisionNo: max(publications.revisionNo) })
        .from(publications)
        .where(eq(publications.quoteId, quoteId));
      return row?.revisionNo ?? 0;
    },

    /**
     * Record a publish of a new revision. The document is copied from the quote's published copy
     * in SQL, as the publish itself copies it, so it is not shipped to the server and back; the
     * caller has just written that copy under the quote's lock.
     */
    insertPublication: async (values: NewClientQuotePublication): Promise<void> => {
      await db.orm.insert(publications).values({
        ...values,
        data: sql`(SELECT ${quotes.publishedData} FROM ${quotes} WHERE ${quotes.id} = ${values.quoteId})`,
      });
    },

    /** Re-date the live publication: the same revision published again. */
    redatePublication: async (
      publicationId: string,
      publish: { publishedAt: Date; publishedByMembershipId: string },
    ): Promise<void> => {
      await db.orm
        .update(publications)
        .set(publish)
        .where(eq(publications.id, publicationId));
    },

    supersedePublication: async (publicationId: string, at: Date): Promise<void> => {
      await db.orm
        .update(publications)
        .set({ supersededAt: at })
        .where(eq(publications.id, publicationId));
    },

    /** Stamp the quote's live publication withdrawn, when there is one. */
    withdrawLivePublication: async (quoteId: string, at: Date): Promise<void> => {
      await db.orm
        .update(publications)
        .set({ withdrawnAt: at })
        .where(
          and(
            eq(publications.quoteId, quoteId),
            isNull(publications.supersededAt),
            isNull(publications.withdrawnAt),
          ),
        );
    },

    /**
     * Keep the customer's feedback with the publication it was written on: the newest one of the
     * revision it names, else the newest of all. False when the quote has no publication at all
     * to hold it, and nothing is written.
     */
    archiveFeedback: async (
      quoteId: string,
      feedback: ArchivedClientQuoteFeedback,
    ): Promise<boolean> => {
      const [target] = await db.orm
        .select({ id: publications.id })
        .from(publications)
        .where(eq(publications.quoteId, quoteId))
        .orderBy(
          desc(
            sql`${publications.sourceRevision} = ${feedback.customerFeedbackRevision ?? -1}`,
          ),
          desc(publications.revisionNo),
        )
        .limit(1);
      if (!target) return false;
      await db.orm
        .update(publications)
        .set({
          feedback: feedback.customerFeedback,
          feedbackVersion: feedback.customerFeedbackVersion,
          feedbackRevision: feedback.customerFeedbackRevision,
          feedbackAt: feedback.customerFeedbackAt,
          feedbackByMembershipId: feedback.customerFeedbackByMembershipId,
        })
        .where(eq(publications.id, target.id));
      return true;
    },

    /** Clear the quote's live feedback, all but its version, which keeps counting saves. */
    clearLiveFeedback: async (quoteId: string): Promise<void> => {
      await db.orm
        .update(quotes)
        .set({
          customerFeedback: null,
          customerFeedbackRevision: null,
          customerFeedbackAt: null,
          customerFeedbackByMembershipId: null,
        })
        .where(eq(quotes.id, quoteId));
    },

    /** The published history of the given quotes, newest first, withdrawn revisions left out.
     *  The caller passes quotes it has already scoped to the customer. */
    listPublicationHistory: async (
      quoteIds: string[],
    ): Promise<ClientQuoteHistoryRow[]> => {
      if (quoteIds.length === 0) return [];
      return db.orm
        .select({
          quoteId: publications.quoteId,
          revisionNo: publications.revisionNo,
          title: publications.title,
          publishedAt: publications.publishedAt,
          supersededAt: publications.supersededAt,
        })
        .from(publications)
        .where(
          and(inArray(publications.quoteId, quoteIds), isNull(publications.withdrawnAt)),
        )
        .orderBy(asc(publications.quoteId), desc(publications.revisionNo));
    },

    /**
     * One published revision of a quote on the customer's project, scoped as the list is: the
     * project is the customer org's, and the quote is published there now — a withdrawn quote
     * shows the customer none of its history. A withdrawn revision, an unknown number and
     * another org's quote all resolve to nothing.
     */
    findPublishedRevision: async (
      customerOrgId: string,
      projectId: string,
      quoteId: string,
      revisionNo: number,
    ): Promise<PublishedRevisionRow | undefined> => {
      const [row] = await db.orm
        .select({
          revisionNo: publications.revisionNo,
          title: publications.title,
          publishedAt: publications.publishedAt,
          supersededAt: publications.supersededAt,
          data: publications.data,
          archivedFeedback: publications.feedback,
          archivedFeedbackRevision: publications.feedbackRevision,
          archivedFeedbackVersion: publications.feedbackVersion,
          archivedFeedbackByMembershipId: publications.feedbackByMembershipId,
          archivedFeedbackAt: publications.feedbackAt,
          archivedFeedbackByName: archivedAuthorUser.fullName,
          ...feedbackColumns,
        })
        .from(publications)
        .innerJoin(
          quotes,
          and(eq(quotes.id, publications.quoteId), isNotNull(quotes.publishedData)),
        )
        .innerJoin(
          boxbuildProjects,
          and(
            eq(boxbuildProjects.id, quotes.projectId),
            eq(boxbuildProjects.orgId, customerOrgId),
          ),
        )
        .leftJoin(
          feedbackAuthor,
          eq(feedbackAuthor.id, quotes.customerFeedbackByMembershipId),
        )
        .leftJoin(feedbackAuthorUser, eq(feedbackAuthorUser.id, feedbackAuthor.userId))
        .leftJoin(
          archivedAuthor,
          eq(archivedAuthor.id, publications.feedbackByMembershipId),
        )
        .leftJoin(archivedAuthorUser, eq(archivedAuthorUser.id, archivedAuthor.userId))
        .where(
          and(
            eq(publications.quoteId, quoteId),
            eq(quotes.projectId, projectId),
            eq(publications.revisionNo, revisionNo),
            isNull(publications.withdrawnAt),
          ),
        )
        .limit(1);
      if (!row) return undefined;
      return {
        revisionNo: row.revisionNo,
        title: row.title,
        publishedAt: row.publishedAt,
        supersededAt: row.supersededAt,
        data: row.data,
        archivedFeedback: {
          customerFeedback: row.archivedFeedback,
          customerFeedbackRevision: row.archivedFeedbackRevision,
          customerFeedbackVersion: row.archivedFeedbackVersion ?? 0,
          customerFeedbackByMembershipId: row.archivedFeedbackByMembershipId,
          customerFeedbackAt: row.archivedFeedbackAt,
          customerFeedbackByName: row.archivedFeedbackByName,
        },
        liveFeedback: {
          customerFeedback: row.customerFeedback,
          customerFeedbackRevision: row.customerFeedbackRevision,
          customerFeedbackVersion: row.customerFeedbackVersion,
          customerFeedbackByMembershipId: row.customerFeedbackByMembershipId,
          customerFeedbackAt: row.customerFeedbackAt,
          customerFeedbackByName: row.customerFeedbackByName,
        },
      };
    },
  };
};

export type BoxBuildClientQuoteRepository = ReturnType<
  typeof createBoxBuildClientQuoteRepository
>;
