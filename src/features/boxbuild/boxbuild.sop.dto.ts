import type { AssemblySopView, IssuedAssemblySopRow } from './boxbuild.sop.repository.js';
import type { CustomerAssemblySop, VendorAssemblySop } from './boxbuild.sop.schema.js';

/**
 * Pure row -> response mappers for assembly SOPs. The return types are the `z.infer<>` DTOs, so a
 * schema change fails to compile here until the mapper follows.
 */

/** The vendor's SOP: the working copy, and where the issued copy stands. */
export const toVendorAssemblySop = (sop: AssemblySopView): VendorAssemblySop => ({
  id: sop.id,
  projectId: sop.projectId,
  vendorOrgId: sop.vendorOrgId,
  title: sop.title,
  docCode: sop.docCode,
  revision: sop.revision,
  data: sop.data,
  issuedRevision: sop.issuedRevision,
  issuedAt: sop.issuedAt ? sop.issuedAt.toISOString() : null,
  // Every save is a new revision, so a working copy the customer has not been issued is one
  // whose revision is not the issued one — including an SOP never issued at all.
  hasUnissuedChanges: sop.issuedRevision !== sop.revision,
  // A member who left (membership set null) reads as nobody; one who never set a name keeps the
  // slot with a null name, so the client can still say "saved".
  updatedBy: sop.updatedByMembershipId ? { name: sop.updatedByName } : null,
  issuedBy: sop.issuedAt && sop.issuedByMembershipId ? { name: sop.issuedByName } : null,
  createdAt: sop.createdAt.toISOString(),
  updatedAt: sop.updatedAt.toISOString(),
});

/** One vendor's SOP as the customer reads it — built from the issued columns alone. */
export const toCustomerAssemblySop = (
  sop: IssuedAssemblySopRow,
): CustomerAssemblySop => ({
  id: sop.id,
  vendorOrg: { id: sop.vendorOrgId, name: sop.vendorOrgName },
  title: sop.issuedTitle,
  // The issued document's own code: the working copy's may have moved on since.
  docCode: sop.issuedData.document.code,
  revision: sop.issuedRevision,
  issuedAt: sop.issuedAt.toISOString(),
  data: sop.issuedData,
});
