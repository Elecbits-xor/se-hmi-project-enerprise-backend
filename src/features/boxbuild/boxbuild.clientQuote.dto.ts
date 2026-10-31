import type {
  ClientQuoteFeedbackColumns,
  ClientQuoteView,
  PublishedClientQuoteRow,
} from './boxbuild.clientQuote.repository.js';
import type {
  ClientQuoteFeedback,
  CustomerClientQuote,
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

/** One vendor's quote as the customer reads it — built from the published columns alone. */
export const toCustomerClientQuote = (
  quote: PublishedClientQuoteRow,
): CustomerClientQuote => ({
  id: quote.id,
  vendorOrg: { id: quote.vendorOrgId, name: quote.vendorOrgName },
  title: quote.publishedTitle,
  revision: quote.publishedRevision,
  publishedAt: quote.publishedAt.toISOString(),
  data: quote.publishedData,
  feedback: toClientQuoteFeedback(quote),
});
