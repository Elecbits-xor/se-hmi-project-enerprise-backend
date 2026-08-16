import type { OrgInviteRow } from '../../db/schema/index.js';
import type { RelationshipStatus } from '../../shared/constants/constants.js';
import type { VendorRelationshipRow } from './relationships.repository.js';
import type {
  OrgInviteSummary,
  SentVendorInvite,
  VendorCandidate,
  VendorRelationship,
} from './relationships.schema.js';

/**
 * Pure row -> response mappers for the relationships feature. Each return type is the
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

// The relationship row that add-vendor's `linked` outcome returns (the state) plus the
// vendor org it points at (from the resolved candidate).
type LinkedRelationshipRow = {
  id: string;
  status: RelationshipStatus;
  createdAt: Date;
  updatedAt: Date;
};

/** Assemble the `linked` outcome from the chosen vendor org and the new/updated link. */
export const toLinkedVendor = (
  vendor: VendorCandidate,
  rel: LinkedRelationshipRow,
): VendorRelationship => ({
  relationshipId: rel.id,
  status: rel.status,
  vendor: { id: vendor.orgId, name: vendor.name, slug: vendor.slug },
  createdAt: rel.createdAt.toISOString(),
  updatedAt: rel.updatedAt.toISOString(),
});

/** The onboarding invite as the `invited` outcome returns it. */
export const toOrgInviteSummary = (i: OrgInviteRow): OrgInviteSummary => ({
  id: i.id,
  email: i.email,
  status: i.status,
  expiresAt: i.expiresAt.toISOString(),
});

/** A sent vendor invite as the customer's invite list returns it. */
export const toSentVendorInvite = (i: OrgInviteRow): SentVendorInvite => ({
  id: i.id,
  email: i.email,
  services: i.services,
  status: i.status,
  createdAt: i.createdAt.toISOString(),
  expiresAt: i.expiresAt.toISOString(),
  acceptedAt: i.acceptedAt ? i.acceptedAt.toISOString() : null,
});
