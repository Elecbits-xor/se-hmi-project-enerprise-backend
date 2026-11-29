import type {
  ClientQuoteFeedbackColumns,
  ClientQuoteHistoryRow,
  ClientQuoteView,
  PublishedClientQuoteRow,
  PublishedRevisionRow,
} from './boxbuild.clientQuote.repository.js';
import type {
  ClientQuoteFeedback,
  ClientQuoteHistoryEntry,
  CustomerClientQuote,
  CustomerClientQuoteRevision,
  VendorClientQuote,
} from './boxbuild.clientQuote.schema.js';

/**
 * Pure row -> response mappers for box build client quotes. The return types are the `z.infer<>`
 * DTOs, so a schema change fails to compile here until the mapper follows.
 */

/** The customer's feedback on a quote, or null while they have saved none. The feedback, its
 *  revision and its time are set together (a CHECK constraint), so one being null means none. */
export const toClientQuoteFeedback = (
  quote: ClientQuoteFeedbackColumns,
): ClientQuoteFeedback | null =>
  quote.customerFeedback &&
  quote.customerFeedbackRevision !== null &&
  quote.customerFeedbackAt
    ? {
        version: quote.customerFeedbackVersion,
        revision: quote.customerFeedbackRevision,
        rows: quote.customerFeedback.rows.map(({ key, text }) => ({ key, text })),
        updatedAt: quote.customerFeedbackAt.toISOString(),
        // A member who left (membership set null) reads as nobody, as elsewhere on the quote.
        updatedBy: quote.customerFeedbackByMembershipId
          ? { name: quote.customerFeedbackByName }
          : null,
      }
    : null;

/** The vendor's quote: the working copy, its approval, and where the published copy stands. */
export const toVendorClientQuote = (quote: ClientQuoteView): VendorClientQuote => ({
  id: quote.id,
  projectId: quote.projectId,
  vendorOrgId: quote.vendorOrgId,
  title: quote.title,
  stage: quote.stage,
  revision: quote.revision,
  data: quote.data,
  approvedRevision: quote.approvedRevision,
  approvedAt: quote.approvedAt ? quote.approvedAt.toISOString() : null,
  // A member who left (membership set null) reads as nobody; one who never set a name keeps the
  // slot with a null name, so the client can still say "approved".
  approvedBy:
    quote.approvedAt && quote.approvedByMembershipId
      ? { name: quote.approvedByName }
      : null,
  publishedRevision: quote.publishedRevision,
  publishedRevisionNo:
    quote.publishedRevision === null ? null : quote.publishedRevisionNo,
  publishedAt: quote.publishedAt ? quote.publishedAt.toISOString() : null,
  publishedBy:
    quote.publishedAt && quote.publishedByMembershipId
      ? { name: quote.publishedByName }
      : null,
  // Every save is a new revision, so the customer is behind exactly when what is published is a
  // revision other than the current one. Nothing published is not "unpublished changes": the
  // published pill already says the customer has nothing.
  hasUnpublishedChanges:
    quote.publishedRevision !== null && quote.publishedRevision !== quote.revision,
  updatedBy: quote.updatedByMembershipId ? { name: quote.updatedByName } : null,
  createdAt: quote.createdAt.toISOString(),
  updatedAt: quote.updatedAt.toISOString(),
  customerFeedback: toClientQuoteFeedback(quote),
});

export const toClientQuoteHistoryEntry = (
  entry: Omit<ClientQuoteHistoryRow, 'quoteId'>,
): ClientQuoteHistoryEntry => ({
  revisionNo: entry.revisionNo,
  title: entry.title,
  publishedAt: entry.publishedAt.toISOString(),
  supersededAt: entry.supersededAt ? entry.supersededAt.toISOString() : null,
});

/** One vendor's quote as the customer reads it — built from the published columns alone, with
 *  its published history (newest first) and the live publication's number. */
export const toCustomerClientQuote = (
  quote: PublishedClientQuoteRow & { revisionNo: number },
  history: ClientQuoteHistoryRow[],
): CustomerClientQuote => ({
  id: quote.id,
  vendorOrg: { id: quote.vendorOrgId, name: quote.vendorOrgName },
  title: quote.publishedTitle,
  revision: quote.publishedRevision,
  revisionNo: quote.revisionNo,
  publishedAt: quote.publishedAt.toISOString(),
  data: quote.publishedData,
  feedback: toClientQuoteFeedback(quote),
  history: history.map(toClientQuoteHistoryEntry),
});

/** One published revision read back by the customer. The current one shows the live feedback; a
 *  superseded one the feedback kept with it when the next revision was published. */
export const toCustomerClientQuoteRevision = (
  row: PublishedRevisionRow,
): CustomerClientQuoteRevision => ({
  revision: {
    ...toClientQuoteHistoryEntry(row),
    data: row.data,
    feedback: toClientQuoteFeedback(
      row.supersededAt === null ? row.liveFeedback : row.archivedFeedback,
    ),
  },
});
