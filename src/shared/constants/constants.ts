// Membership roles
export const ROLES = ['member', 'admin', 'owner'] as const;
export type Role = (typeof ROLES)[number];

export const DEFAULT_ROLE: Role = 'member';

// Roles an owner may assign when inviting someone (never 'owner').
export const INVITABLE_ROLES = ['member', 'admin'] as const;
export type InvitableRole = (typeof INVITABLE_ROLES)[number];

// Lifecycle of an invitation. Expiry is derived from expiresAt, not a status.
export const INVITATION_STATUSES = ['pending', 'accepted', 'revoked'] as const;
export type InvitationStatus = (typeof INVITATION_STATUSES)[number];

export const DEFAULT_INVITATION_STATUS: InvitationStatus = 'pending';

// Customer<->vendor relationship lifecycle.
export const RELATIONSHIP_STATUSES = ['pending', 'active', 'removed'] as const;
export type RelationshipStatus = (typeof RELATIONSHIP_STATUSES)[number];

export const DEFAULT_RELATIONSHIP_STATUS: RelationshipStatus = 'active';

// The platform org every new org is auto-connected to (as their vendor).
// Looked up by this slug; if absent, the auto-connection is skipped.
export const ELECBITS_ORG_SLUG = 'elecbits';
