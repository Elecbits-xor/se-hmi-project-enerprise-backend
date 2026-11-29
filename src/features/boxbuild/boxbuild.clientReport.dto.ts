import type {
  ClientReportView,
  PublishedClientReportRow,
} from './boxbuild.clientReport.repository.js';
import type {
  CustomerClientReport,
  VendorClientReport,
} from './boxbuild.clientReport.schema.js';

/**
 * Pure row -> response mappers for box build client reports. The return types are the `z.infer<>`
 * DTOs, so a schema change fails to compile here until the mapper follows.
 */

/** The vendor's report: the document as last saved, and whether the customer reads it. */
export const toVendorClientReport = (report: ClientReportView): VendorClientReport => ({
  id: report.id,
  kind: report.kind,
  title: report.title,
  revision: report.revision,
  publishedAt: report.publishedAt ? report.publishedAt.toISOString() : null,
  // A member who left (membership set null) reads as nobody, as on the client quote.
  publishedBy:
    report.publishedAt && report.publishedByMembershipId
      ? { name: report.publishedByName }
      : null,
  updatedAt: report.updatedAt.toISOString(),
  data: report.data,
});

/** One vendor's published report, as the customer reads it. */
export const toCustomerClientReport = (
  report: PublishedClientReportRow,
): CustomerClientReport => ({
  id: report.id,
  kind: report.kind,
  vendorOrg: { id: report.vendorOrgId, name: report.vendorOrgName },
  title: report.title,
  revision: report.revision,
  publishedAt: report.publishedAt.toISOString(),
  data: report.data,
});
