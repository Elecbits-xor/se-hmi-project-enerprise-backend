import type { VendorRecordView } from './boxbuild.vendorRecord.repository.js';
import type { VendorRecord } from './boxbuild.vendorRecord.schema.js';

/**
 * Pure row -> response mapper for box build vendor records. The return type is the `z.infer<>`
 * DTO, so a schema change fails to compile here until the mapper follows.
 */
export const toVendorRecord = (record: VendorRecordView): VendorRecord => ({
  id: record.id,
  kind: record.kind,
  title: record.title,
  revision: record.revision,
  updatedAt: record.updatedAt.toISOString(),
  // A member who left (membership set null) reads as nobody.
  updatedBy: record.updatedByMembershipId ? { name: record.updatedByName } : null,
  data: record.data,
});
