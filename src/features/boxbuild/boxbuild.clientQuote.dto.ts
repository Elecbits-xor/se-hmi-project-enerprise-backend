import type {
  ClientQuoteView,
  PublishedClientQuoteRow,
} from './boxbuild.clientQuote.repository.js';
import type {
  CustomerClientQuote,
  VendorClientQuote,
} from './boxbuild.clientQuote.schema.js';

/**
 * Pure row -> response mappers for box build client quotes. The return types are the `z.infer<>`
 * DTOs, so a schema change fails to compile here until the mapper follows.
 */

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
});
