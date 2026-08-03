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

// The kinds of project. Each kind is its OWN table (cs_projects today), so a
// project's type is implied by its source table, not stored per row.
export const PROJECT_TYPES = ['component_sourcing'] as const;
export type ProjectType = (typeof PROJECT_TYPES)[number];
export const DEFAULT_PROJECT_TYPE: ProjectType = 'component_sourcing';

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

// Enrichment lifecycle of a BOM line — also its work-queue state (a worker claims
// 'pending' rows, moves them to 'fetching', then settles them). Fixed, small set,
// so it's a real DB enum (unlike supplier_offers.source, which stays open TEXT).
export const ENRICHMENT_STATUSES = [
  'pending', // queued, not yet claimed
  'fetching', // a worker owns it right now
  'sourced', // confirmed + priced; component_id is set
  'no_source', // no provider has this MPN (fake/typo) — don't retry
  'failed', // transient error (API down/timeout) — safe to retry
] as const;
export type EnrichmentStatus = (typeof ENRICHMENT_STATUSES)[number];

export const DEFAULT_ENRICHMENT_STATUS: EnrichmentStatus = 'pending';

// Why a provider's offer isn't a real price (bom_quote_offers.reason). NULL means
// priced. The UI renders each; the worker's retry logic keys on terminal vs
// transient: out_of_stock/not_found are terminal (don't retry), the rest transient.
export const OFFER_REASONS = [
  'out_of_stock', // carries it but 0 available — terminal
  'not_found', // provider doesn't carry this MPN — terminal
  'no_price', // carries it but lists no orderable price (contact-for-pricing/obsolete) — terminal
  'auth_error', // credentials rejected — transient
  'token_error', // token fetch/refresh failed — transient
  'rate_limited', // 429 — transient
  'server_error', // provider 5xx — transient
  'timeout', // no response in time — transient
] as const;
export type OfferReason = (typeof OFFER_REASONS)[number];

// Caveats that ride ALONGSIDE a real, priced offer (bom_quote_offers.flags) — NOT
// the same axis as `reason`. `reason != null` means "not a real price"; a flag means
// the offer IS priced but the buyer must know something:
//   qty_bumped_to_moq  — line qty was below the variation's MOQ, so we bumped the
//                        quantity up to the MOQ and priced there (see adjusted_qty)
//   insufficient_stock — available stock is less than the required quantity
// Both can apply at once, so the column is an array.
export const OFFER_FLAGS = ['qty_bumped_to_moq', 'insufficient_stock'] as const;
export type OfferFlag = (typeof OFFER_FLAGS)[number];

// The distributors we source offers from — supplier_offers.source,
// components.primary_source, and bom_quote_offers.source all draw from this set. An
// enum, not free text: a new distributor is a deliberate, migrated addition, not any
// string that happens to slip in. Add 'vendor' here when vendor quoting lands.
export const OFFER_SOURCES = ['digikey', 'mouser'] as const;
export type OfferSource = (typeof OFFER_SOURCES)[number];

// How components.hsn_code was determined — the provenance of the stored tariff
// code, so re-enrichment knows whether to trust it or re-classify. The code itself
// is NEVER null (a default is always applied); this column says whether that value
// is a real classification or a stand-in, and if a stand-in, why:
//   matched          — the classifier matched a real tariff line — FINAL, keep it
//   default_no_match — the classifier ran but nothing matched; the default code was
//                      applied — FINAL (deterministic: re-running won't change it)
//   default_error    — classification couldn't complete (embedding/DB error, or no
//                      description); the default code was applied — REFETCH next pass
export const HSN_CODE_REASONS = ['matched', 'default_no_match', 'default_error'] as const;
export type HsnCodeReason = (typeof HSN_CODE_REASONS)[number];

// The two anchor columns a valid BOM must expose; used to locate the header row.
export const BOM_HEADER_KEYS = ['mpn', 'quantity'] as const;
export type BomHeaderKey = (typeof BOM_HEADER_KEYS)[number];

/** Scan only the first N rows for the header — it's always near the top of a BOM. */
export const BOM_HEADER_SEARCH_LIMIT = 200;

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
