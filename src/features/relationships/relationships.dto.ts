import type { RelationshipStatus } from '../../shared/constants/constants.js';
import type {
  PartnerOrgRef,
  PartnerRelationshipRow,
} from './relationships.repository.js';
import type { CustomerRelationship, VendorRelationship } from './relationships.schema.js';

/**
 * Pure row -> response mappers for the relationships feature. Each return type is the
 * `z.infer<>` DTO, so a schema change fails to compile here until the mapper is updated —
 * the response can't silently drift from what's documented.
 */
export const toVendorRelationship = (r: PartnerRelationshipRow): VendorRelationship => ({
  relationshipId: r.relationshipId,
  status: r.status,
  vendor: { id: r.partnerId, name: r.partnerName, slug: r.partnerSlug },
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

/** The same row read from the vendor's end. One query feeds both mappers; only the key the
 *  partner org is filed under differs, which is exactly what each face calls it. */
export const toCustomerRelationship = (
  r: PartnerRelationshipRow,
): CustomerRelationship => ({
  relationshipId: r.relationshipId,
  status: r.status,
  customer: { id: r.partnerId, name: r.partnerName, slug: r.partnerSlug },
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

// The relationship row a single-row mutation returns (its state), separate from the vendor
// org it points at — the two are read in the same transaction but not joined.
type RelationshipStateRow = {
  id: string;
  status: RelationshipStatus;
  createdAt: Date;
  updatedAt: Date;
};

/** Assemble one vendor from a link and the org it points at, for the single-row responses
 *  (remove) where the two halves aren't joined into a list row. */
export const toVendorFromParts = (
  vendor: PartnerOrgRef,
  rel: RelationshipStateRow,
): VendorRelationship => ({
  relationshipId: rel.id,
  status: rel.status,
  vendor: { id: vendor.orgId, name: vendor.name, slug: vendor.slug },
  createdAt: rel.createdAt.toISOString(),
  updatedAt: rel.updatedAt.toISOString(),
});
