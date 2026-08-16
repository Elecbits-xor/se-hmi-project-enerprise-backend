import type { OrgInviteRow } from '../../db/schema/index.js';
import type { RelationshipStatus } from '../../shared/constants/constants.js';
import type { VendorRelationshipRow } from './relationships.repository.js';
import type {
  OrgInvitePreview,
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

/**
 * An onboarding invite as its public preview. Pure: the service resolves the inviter name,
 * the userExists flag, and the time-dependent `expired` (kept out of here so the mapper stays
 * deterministic) and passes them in; `usable` follows from status + expired.
 */
export const toOrgInvitePreview = (
  i: OrgInviteRow,
  ctx: {
    inviterOrgName: string;
    inviterName: string | null;
    userExists: boolean;
    expired: boolean;
  },
): OrgInvitePreview => ({
  inviterOrgId: i.inviterOrgId,
  inviterOrgName: ctx.inviterOrgName,
  inviterName: ctx.inviterName,
  email: i.email,
  inviteeRole: i.inviteeRole,
  services: i.services,
  status: i.status,
  expiresAt: i.expiresAt.toISOString(),
  expired: ctx.expired,
  usable: i.status === 'pending' && !ctx.expired,
  userExists: ctx.userExists,
});
