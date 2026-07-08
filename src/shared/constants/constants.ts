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

// --- Component sourcing ---
// Option sets for the project schema. Stored as jsonb (not DB enums), so these are
// enforced by Zod at the boundary; promote to a pgEnum only if one becomes a column.
export const CURRENCIES = ['INR', 'USD'] as const;
export type Currency = (typeof CURRENCIES)[number];

export const PRODUCTION_STAGES = ['ongoing', 'new_project'] as const;
export type ProductionStage = (typeof PRODUCTION_STAGES)[number];

export const ALTERNATE_SUGGESTIONS = ['by_customer', 'by_elecbits'] as const;
export type AlternateSuggestion = (typeof ALTERNATE_SUGGESTIONS)[number];

export const PAYMENT_TERMS = [50, 75, 100] as const;
export type PaymentTerm = (typeof PAYMENT_TERMS)[number];

export const DEFAULT_PAYMENT_TERM: PaymentTerm = 100;

/** Rows sampled from the top for column detection (header + a few data rows). */
export const BOM_DETECT_SAMPLE_RECORDS = 100;

/** Token cap for the cheap column-detection call. */
export const BOM_DETECT_MAX_TOKENS = 8000;

// --- AWS Bedrock (AI) ---
// Model-agnostic: every model is called through bedrock-runtime Converse.
export const BEDROCK_REQUEST_TIMEOUT_MS = 120_000;

export const BEDROCK_AI_EMPTY_RESPONSE_CODE = 'AI_EMPTY_RESPONSE';
