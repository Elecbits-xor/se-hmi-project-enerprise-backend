import type { VendorRelationshipRow } from './relationships.repository.js';
import type { VendorRelationship } from './relationships.schema.js';

/**
 * Pure row -> response mapper for the customer's vendor list. The return type is the
 * `z.infer<>` DTO, so a schema change fails to compile here until the mapper is updated —
 * the response can't silently drift from what's documented.
 */
export const toVendorRelationship = (r: VendorRelationshipRow): VendorRelationship => ({
  relationshipId: r.relationshipId,
  status: r.status,
  vendor: { id: r.vendorId, name: r.vendorName, slug: r.vendorSlug },
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});
