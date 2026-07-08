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

// The two anchor columns a valid BOM must expose; used to locate the header row.
export const BOM_HEADER_KEYS = ['mpn', 'quantity'] as const;
export type BomHeaderKey = (typeof BOM_HEADER_KEYS)[number];

/** Known header labels per anchor, matched (normalised) to find the header row. */
export const BOM_HEADER_ALIASES: Record<BomHeaderKey, string[]> = {
  mpn: [
    'mpn',
    'manufacturer part number',
    'manufacturing part number',
    'manufacturer part no',
    'manufacturer part #',
    'manufacturer pn',
    'manufacturer p/n',
    'manufacturer number',
    'mfr part number',
    'mfr part no',
    'mfr part #',
    'mfr pn',
    'mfr p/n',
    'mfr #',
    'mfg part number',
    'mfg part no',
    'mfg pn',
    'mfg p/n',
    'manuf part number',
    'vendor part number',
    'vendor part no',
    'vendor pn',
    'supplier part number',
    'supplier part no',
    'supplier pn',
    'oem part number',
    'oem pn',
    'part number',
    'part no',
    'part num',
    'part #',
    'part id',
    'partnumber',
    'part_number',
    'part-number',
    'component part number',
    'mpn number',
    'mpn #',
    'pn',
    'p/n',
    'pn#',
  ],
  quantity: [
    'qty',
    'quantity',
    'required quantity',
    'req qty',
    'required qty',
    'bom qty',
    'qty per',
    'qty/board',
    'qty per board',
    'qty per assembly',
    'qty per unit',
    'quantity per',
    'count',
    'no of parts',
    'units',
    'qnty',
    'quantitiy',
    'total qty',
    'line qty',
    'qty required',
    'qty needed',
  ],
};

// --- AWS Bedrock (AI) ---
// Model-agnostic: every model is called through bedrock-runtime Converse.
export const BEDROCK_REQUEST_TIMEOUT_MS = 120_000;

export const BEDROCK_AI_EMPTY_RESPONSE_CODE = 'AI_EMPTY_RESPONSE';
