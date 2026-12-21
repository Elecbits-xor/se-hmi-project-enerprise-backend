// The three front doors. A membership is on exactly one — that's what lets one org
// both buy and sell. Deliberately no default: a guessed portal is the wrong face.
export const PORTAL_TYPES = ['customer', 'vendor', 'platform'] as const;
export type PortalType = (typeof PORTAL_TYPES)[number];

/**
 * The two faces an ORG can hold. Every portal minus 'platform': the platform is a front door
 * for staff, not a side of a customer's or vendor's company, so nothing an org owns — a
 * relationship, an invite, a document — can belong to it.
 *
 * Written out rather than filtered from PORTAL_TYPES so it keeps its literal tuple type
 * (pgEnum and z.enum both need one); `satisfies` is what ties it back, so a value that stops
 * being a portal type fails to compile here. A NEW portal is deliberately not an org face
 * until someone says so.
 */
export const ORG_FACES = ['customer', 'vendor'] as const satisfies readonly PortalType[];
export type OrgFace = (typeof ORG_FACES)[number];

/**
 * Membership roles are FREE TEXT — a label (`Procurement Lead`, `Buyer`), not a capability.
 * Access comes from permission groups and inline grants, never from this string.
 *
 * Three names are built in: `owner`, `admin` and `member`. They are always stored lower-case
 * (the `memberships_role_chk` constraint enforces it), so `Admin` typed in the UI is saved as
 * `admin`. Anything else is kept as typed.
 *
 * `owner` is the only role the system reads: owners bypass every permission check, and there
 * is exactly one per org face (`memberships_one_owner_uq`). It is reachable only through the
 * make-owner (ownership transfer) action, never by typing a role name. That is what stops
 * "rename yourself to owner" being a privilege escalation. `admin`, `member` and custom roles
 * carry no access of their own.
 */
export const OWNER_ROLE = 'owner';
export const ADMIN_ROLE = 'admin';
export const MEMBER_ROLE = 'member';

/** The built-in role names, in their canonical (stored) spelling. */
export const BUILT_IN_ROLES = [OWNER_ROLE, ADMIN_ROLE, MEMBER_ROLE] as const;

/** A role name. Kept as a named alias so the intent reads at call sites (not just `string`). */
export type RoleName = string;

/**
 * The role a member gets when none is named — also `memberships.role`'s DB default, so it must
 * keep matching the migrations' `SET DEFAULT 'member'`.
 */
export const DEFAULT_ROLE_NAME = MEMBER_ROLE;

/** What a former owner becomes when ownership is transferred to someone else. */
export const FORMER_OWNER_ROLE = ADMIN_ROLE;

// Bounds for a typed role name; the same rule the `memberships.role` check enforces.
export const ROLE_NAME_MIN_LENGTH = 1;
export const ROLE_NAME_MAX_LENGTH = 50;

/** True when `name` is the reserved owner role, compared case-insensitively so `Owner`,
 *  `OWNER` and `owner` are all refused as typed role names. */
export const isOwnerRole = (name: string): boolean =>
  name.trim().toLowerCase() === OWNER_ROLE;

/**
 * Canonical spelling of a role name: trimmed, inner whitespace collapsed, and a built-in name
 * (any case) lower-cased. Custom names keep the casing the owner typed.
 */
export const normaliseRoleName = (name: string): RoleName => {
  const collapsed = name.trim().replace(/\s+/g, ' ');
  const lower = collapsed.toLowerCase();
  return (BUILT_IN_ROLES as readonly string[]).includes(lower) ? lower : collapsed;
};

/** The system group every new member falls back to when no access was chosen for them. */
export const STANDARD_ACCESS_GROUP_KEY = 'standard-access';

// Lifecycle of a member-join invitation (the `invitations` table). Expiry is derived from
// expiresAt, not a status.
export const INVITATION_STATUSES = ['pending', 'accepted', 'revoked'] as const;
export type InvitationStatus = (typeof INVITATION_STATUSES)[number];

export const DEFAULT_INVITATION_STATUS: InvitationStatus = 'pending';

// Lifecycle of a partner invite (the `org_invites` table) — its own enum, distinct from the
// member-join one above, because it needs two extra states. 'org_selected' is the one two-step
// case: a MEMBER of the invitee's org picked the org, and it now awaits that org's OWNER to
// finalize (→ 'accepted', which creates the org_relationships row) or 'rejected'. An owner acting
// directly goes 'pending' → 'accepted' with no intermediate step. 'revoked' is the inviter
// cancelling; expiry is still derived from expiresAt, not a status.
export const ORG_INVITE_STATUSES = [
  'pending',
  'org_selected',
  'accepted',
  'rejected',
  'revoked',
] as const;
export type OrgInviteStatus = (typeof ORG_INVITE_STATUSES)[number];

export const DEFAULT_ORG_INVITE_STATUS: OrgInviteStatus = 'pending';

// Customer<->vendor relationship lifecycle — two states, because a link only ever exists in
// one of two conditions: it is on, or it has been ended.
//
//   active   the two orgs are connected and may trade
//   removed  a link either side dropped; the row stays so history survives and a later
//            re-accept reopens it rather than duplicating the pair
//
// No row exists until a partner invite is accepted, and accepting IS the agreement — both
// companies have now said yes (the inviter by sending, the invitee's owner by accepting), so
// there is nobody left to wait for and a link is born 'active'. There is deliberately no
// platform approval step: XOR does not sit between two orgs that have agreed to work
// together. The elecbits auto-connect at signup writes the same 'active' and so is no longer
// a special case.
//
// The earlier 'pending' / 'pending_approval' / 'rejected' states are gone (dropped from the
// pg enum in 0047). They modelled a platform gate that no longer exists; keeping them would
// leave states nothing writes and nothing advances.
export const RELATIONSHIP_STATUSES = ['active', 'removed'] as const;
export type RelationshipStatus = (typeof RELATIONSHIP_STATUSES)[number];

export const DEFAULT_RELATIONSHIP_STATUS: RelationshipStatus = 'active';

// The PO→PI commercial handshake between a customer and the accepted vendor (see
// po_pi_agreements + docs/po-pi-approval-flow.md). Progression: po_issued → po_accepted →
// pi_issued → pi_accepted. Terminal: po_rejected / pi_rejected (both RELEASE the accepted offer
// back to the compare-list) and cancelled (the deferred cancel-PO escape hatch — kept in the enum
// so it lands without a migration, but nothing writes it in this build).
export const PO_PI_STATUSES = [
  'po_issued',
  'po_accepted',
  'pi_issued',
  'pi_accepted',
  'po_rejected',
  'pi_rejected',
  'cancelled',
] as const;
export type PoPiStatus = (typeof PO_PI_STATUSES)[number];

// Where a vendor stands on a project's RFQ (see rfq_recipients): 'pending' — shared with
// them, awaiting their quote; 'submitted' — they've forwarded a quote to the client;
// 'accepted' — the client accepted this vendor's quote. The row's existence is what grants the
// vendor access; the status tracks quote progress. `accepted` mirrors the per-service quote
// sheet's `accepted_org_selection_id` (the source of truth), kept in sync on accept/un-accept.
export const RFQ_RECIPIENT_STATUSES = ['pending', 'submitted', 'accepted'] as const;
export type RfqRecipientStatus = (typeof RFQ_RECIPIENT_STATUSES)[number];

export const DEFAULT_RFQ_RECIPIENT_STATUS: RfqRecipientStatus = 'pending';

/*
 * Where a project copy stands against the project it was copied from (see project_links).
 *
 *   active    — the copy is the live answer to that origin.
 *   cancelled — abandoned. Nothing sets it yet; there is no endpoint to cancel a link, and the
 *               value exists so that one can be added without a migration.
 *
 * `stale` and `superseded` were here and were removed before anything used them.
 *
 * `stale` was to mean "the ORIGIN moved after the copy was taken". Detecting that needs
 * version control on projects, which does not exist (note 38 §7) — so nothing could ever have
 * set it, and a status nothing sets reads as a promise the code does not keep.
 * `superseded` was to mean "replaced by a newer copy of the same origin", which needs
 * re-copying, which the unique key on (origin, copy_org) forbids outright.
 *
 * Both come back with the feature that gives them meaning, rather than sitting in the enum
 * looking implemented.
 */
export const PROJECT_LINK_STATUSES = ['active', 'cancelled'] as const;
export type ProjectLinkStatus = (typeof PROJECT_LINK_STATUSES)[number];

export const DEFAULT_PROJECT_LINK_STATUS: ProjectLinkStatus = 'active';

// Which relation a chat_threads row represents. A project can host up to three separate
// conversations: the customer with an invited vendor (the original case), the customer with
// platform staff about the project itself, and platform staff with an invited vendor about that
// vendor's participation. `customer_org_id` is present on every kind (it anchors the tenant-safety
// FK to the project regardless of who is actually talking), but `vendor_org_id` / `platform_org_id`
// are populated only for the kinds that involve that side — see chat.ts for which.
export const CHAT_THREAD_KINDS = [
  'customer_vendor',
  'platform_customer',
  'platform_vendor',
] as const;
export type ChatThreadKind = (typeof CHAT_THREAD_KINDS)[number];

// What an invited org will BE in the relationship the invite forms — the generic direction
// that lets one org_invites table serve every case: 'vendor' (a customer inviting a
// supplier, today) or 'customer' (a vendor inviting a buyer, later). Not 'platform' — the
// platform org isn't invited into relationships.
// Same pair as ORG_FACES, aliased rather than restated: what an invited org will BE is a
// face, so the two can't be allowed to drift. The name stays because `org_invite_role` is
// what the column and its pgEnum are called.
export const ORG_INVITE_ROLES = ORG_FACES;
export type OrgInviteRole = OrgFace;

// The platform org every new org is auto-connected to (as their vendor).
// Looked up by this slug; if absent, the auto-connection is skipped.
export const ELECBITS_ORG_SLUG = 'elecbits';

// The board house elecbits sources fabrication through: every new fab project is copied into
// elecbits' customer portal and its RFQ sent here. Looked up by slug; if absent, that is skipped.
export const JLCPCB_ORG_SLUG = 'jlcpcb';

// Elecbits' assembly factory: every new assembly project is copied into elecbits' customer
// portal and its RFQ sent here, the same way fab goes to JLCPCB. Skipped if not seeded.
export const GHP_ORG_SLUG = 'ghp';

/*
 * Suppliers whose quotes come from an API rather than a person.
 *
 * They are ordinary vendor orgs — the platform vendor has a normal customer/vendor
 * relationship with each — so almost nothing treats them specially. The one place it
 * matters is the edit lock: sharing a project to a vendor freezes it, because a human
 * quoted a specific BOM at specific quantities and a line that moves afterwards leaves
 * their price describing a different order. A distributor re-prices on demand, so that
 * reasoning does not apply, and a copy auto-shared to them stays editable (note 40).
 *
 * Slugs rather than a column, deliberately: this is the same shape as
 * `ELECBITS_ORG_SLUG`, and one list in one place is cheaper than an enum nothing else reads.
 * It becomes a column the day something other than this needs the answer.
 *
 * JLCPCB is not here: it is a board fab, not a parts distributor, and `offer_source` has no
 * value for it.
 */
export const DIGIKEY_ORG_SLUG = 'digikey';
export const MOUSER_ORG_SLUG = 'mouser';

// Named individually above so each seed can say which org it is seeding, and composed here so
// the list and the names cannot drift apart. Still a tuple of literals: `as const` over two
// `const` strings types identically to the inline array this replaced.
export const DISTRIBUTOR_ORG_SLUGS = [DIGIKEY_ORG_SLUG, MOUSER_ORG_SLUG] as const;

/*
 * The recipients the platform adds to a project itself, which an RFQ cannot be withdrawn from:
 * elecbits (on every project, at creation), the parts distributors (on a sourcing copy), and the
 * board house and assembly factory elecbits sources through (on its fab and assembly copies).
 *
 * None of them was sent the RFQ by a person, and each is load-bearing: the distributors and the
 * board house price the copy by API, and elecbits' share is what auto-sourcing copies from.
 * Withdrawing one would leave a project half-sourced, so the unsend refuses them by slug.
 */
export const DEFAULT_RFQ_RECIPIENT_SLUGS: readonly string[] = [
  ELECBITS_ORG_SLUG,
  ...DISTRIBUTOR_ORG_SLUGS,
  JLCPCB_ORG_SLUG,
  GHP_ORG_SLUG,
];

/*
 * What KIND of bill of materials a sourcing project holds, and therefore who prices it.
 *
 * `electrical` lines are looked up at DigiKey/Mouser by part number; the other two have no
 * catalogue to look up, so a vendor quotes them by hand. That is the whole behavioural
 * difference — `mechanical` and `other` behave identically and are separated for legibility.
 *
 * Deliberately TEXT + this list, not a pg enum: the set is still settling, and a value must stay
 * addable without a migration and removable at all. `enrichment_status` is an enum because it is
 * fixed; this is not.
 *
 * NOT named `ebom` / `mbom`. In standard PLM vocabulary eBOM is the ENGINEERING bill and mBOM the
 * MANUFACTURING bill derived from it — two stages of one BOM, not two kinds of material. Our
 * customers are manufacturers and would read `mbom` with that meaning. The UI labels them eBOM
 * and mBOM; the database says what it means.
 */
export const BOM_TYPES = ['electrical', 'mechanical', 'other'] as const;
export type BomType = (typeof BOM_TYPES)[number];
export const DEFAULT_BOM_TYPE: BomType = 'electrical';

// Project kinds; each kind has its own detail table under the `projects` supertype.
// Adding a value here fails to compile until that kind has a list source registered
// in projects.source.ts — deliberately, so a kind can't be invisible on the dashboard.
export const PROJECT_TYPES = [
  'component_sourcing',
  'pcb_assembly',
  'pcb_fabrication',
  'boxbuild',
] as const;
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

// --- Box Build -------------------------------------------------------------
// Box build accepts a 25% term the other services do not, so it carries its own set
// and its own default rather than borrowing DEFAULT_PAYMENT_TERM.
export const BOX_BUILD_PAYMENT_TERMS = [25, 50, 75, 100] as const;
export type BoxBuildPaymentTerm = (typeof BOX_BUILD_PAYMENT_TERMS)[number];

export const DEFAULT_BOX_BUILD_PAYMENT_TERM: BoxBuildPaymentTerm = 100;

export const BOX_BUILD_PRODUCTION_STAGES = ['ongoing', 'new_project'] as const;
export type BoxBuildProductionStage = (typeof BOX_BUILD_PRODUCTION_STAGES)[number];

export const BOX_BUILD_TARGET_COST_CURRENCIES = ['INR', 'USD'] as const;
export type BoxBuildTargetCostCurrency =
  (typeof BOX_BUILD_TARGET_COST_CURRENCIES)[number];

export const BOX_BUILD_INDUSTRIES = [
  'AEROSPACE',
  'AUTOMOTIVE',
  'DEFENCE',
  'ELECTRONICS',
  'ENERGY',
  'HEALTHCARE',
  'INDUSTRIAL',
  'IOT',
  'MEDICAL',
  'TELECOM',
  'OTHER',
] as const;
export type BoxBuildIndustry = (typeof BOX_BUILD_INDUSTRIES)[number];

/**
 * The hard ceiling on distinct PCBs in one box build product. Lives here because two
 * layers must agree on it: `createBoxBuildProjectSchema` bounds `boardsCount` at the
 * boundary, and `boxbuild_sections` carries it as a row-level CHECK on `board_index`.
 * The real per-project bound is `<= boards_count`, which no CHECK can express — the
 * service enforces that; this is only the backstop against an obviously bogus index.
 */
export const MAX_BOX_BUILD_BOARDS = 4;

/**
 * Where a box build project sits in its lifecycle, as STORED. The quote states in between
 * are not written here: they are facts of other tables (an offer, a forward, an accept),
 * so the header's `dashboardPhase` derives them rather than this column copying them.
 * Production is written, because nothing else records the moment it began or ended.
 */
export const BOX_BUILD_PHASES = [
  'PROJECT_CREATED',
  'REQUIREMENTS_SUBMITTED',
  'IN_PRODUCTION',
  'COMPLETED',
] as const;
export type BoxBuildPhase = (typeof BOX_BUILD_PHASES)[number];

/**
 * Whether the requirements have been submitted. Every phase past creation implies it, so
 * this is the check the requirement gates use — comparing against `REQUIREMENTS_SUBMITTED`
 * alone would reopen a project's frozen sections the moment production began.
 */
export const isBoxBuildRequirementsSubmitted = (phase: string): boolean =>
  phase !== 'PROJECT_CREATED';

/**
 * How the customer runs a box build, chosen once after creation and before submission.
 *
 * MANUFACTURING is the whole build: every section is owed and the vendor prices all eight
 * categories. SOURCING buys only the stages the customer opened (`sourcing_sections`); only
 * those are owed, reviewed and priced, and the RFQ, quote and PO/PI flow is otherwise the same.
 * A stored null means "not asked yet" and reads as MANUFACTURING everywhere, which is also
 * what every project created before the choice existed is.
 */
export const BOX_BUILD_ENGAGEMENT_MODES = ['MANUFACTURING', 'SOURCING'] as const;
export type BoxBuildEngagementMode = (typeof BOX_BUILD_ENGAGEMENT_MODES)[number];

/**
 * What the dashboard header shows. A superset of the stored phases: the quote states and
 * the hold are derived server-side from the tables that own them (see
 * `boxbuild.production.flow.ts`), in the precedence the API contract fixes.
 */
export const BOX_BUILD_DASHBOARD_PHASES = [
  'PROJECT_CREATED',
  'REQUIREMENTS_SUBMITTED',
  'QUOTE_GENERATION',
  'QUOTE_SENT',
  'QUOTE_APPROVED',
  'IN_PRODUCTION',
  'COMPLETED',
  'ON_HOLD',
] as const;
export type BoxBuildDashboardPhase = (typeof BOX_BUILD_DASHBOARD_PHASES)[number];

/**
 * The project kinds quoted through an RFQ with a single accepted seller: component sourcing,
 * fabrication and assembly. A box build is not here; its quotes and production work differently.
 */
/**
 * How many versions a project schedule keeps (docs/47). Each add, edit or delete saves one; past
 * this many, the oldest is dropped. Enforced by a CHECK on `project_schedules.versions` too.
 */
export const PROJECT_SCHEDULE_MAX_VERSIONS = 5;

export const QUOTED_PROJECT_TYPES = [
  'component_sourcing',
  'pcb_fabrication',
  'pcb_assembly',
] as const satisfies readonly ProjectType[];
export type QuotedProjectType = (typeof QUOTED_PROJECT_TYPES)[number];

export const isQuotedProjectType = (type: ProjectType): type is QuotedProjectType =>
  (QUOTED_PROJECT_TYPES as readonly string[]).includes(type);

// --- Box build production ----------------------------------------------------
// Text + Zod rather than pgEnums, for the reason the section statuses are: the shop floor
// vocabulary is new and still settling, and a new value must not cost a migration.

// Stages done once for the whole batch: the vendor starts and completes them by hand.
export const BOX_BUILD_BATCH_STAGES = [
  'componentProcurement',
  'pcbFabrication',
  'pcbAssembly',
  'firmware',
  'enclosure',
] as const;
export type BoxBuildBatchStage = (typeof BOX_BUILD_BATCH_STAGES)[number];

// Stages every serialised unit passes through, IN ORDER — a PASS moves a unit one step on.
export const BOX_BUILD_UNIT_STAGES = [
  'productAssembly',
  'testingAndValidation',
  'packagingAndLogistics',
] as const;
export type BoxBuildUnitStage = (typeof BOX_BUILD_UNIT_STAGES)[number];

export const BOX_BUILD_STATION_STATUSES = [
  'NOT_STARTED',
  'IN_PROGRESS',
  'BLOCKED',
  'COMPLETED',
] as const;
export type BoxBuildStationStatus = (typeof BOX_BUILD_STATION_STATUSES)[number];

export const BOX_BUILD_UNIT_STATUSES = [
  'IN_PROGRESS',
  'IN_REWORK',
  'COMPLETED',
  'SCRAPPED',
] as const;
export type BoxBuildUnitStatus = (typeof BOX_BUILD_UNIT_STATUSES)[number];

export const BOX_BUILD_VERDICTS = ['PASS', 'FAIL'] as const;
export type BoxBuildVerdict = (typeof BOX_BUILD_VERDICTS)[number];

export const BOX_BUILD_REWORK_STATUSES = [
  'PENDING',
  'IN_REWORK',
  'RESOLVED',
  'SCRAPPED',
] as const;
export type BoxBuildReworkStatus = (typeof BOX_BUILD_REWORK_STATUSES)[number];

// Listed worst first: the rework list sorts by this order.
export const BOX_BUILD_REWORK_SEVERITIES = ['CRITICAL', 'MAJOR', 'MINOR'] as const;
export type BoxBuildReworkSeverity = (typeof BOX_BUILD_REWORK_SEVERITIES)[number];

export const BOX_BUILD_REWORK_STAGES = ['IN_PRODUCTION', 'POST_PRODUCTION'] as const;
export type BoxBuildReworkStage = (typeof BOX_BUILD_REWORK_STAGES)[number];

export const BOX_BUILD_PRIORITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const;
export type BoxBuildPriority = (typeof BOX_BUILD_PRIORITIES)[number];

export const BOX_BUILD_MEDIA_KINDS = ['photo', 'video', 'document'] as const;
export type BoxBuildMediaKind = (typeof BOX_BUILD_MEDIA_KINDS)[number];

export const BOX_BUILD_MILESTONE_STATUSES = [
  'PENDING',
  'DUE',
  'PAID',
  'CANCELLED',
] as const;
export type BoxBuildMilestoneStatus = (typeof BOX_BUILD_MILESTONE_STATUSES)[number];

/**
 * Review state of ONE saved requirement section. The customer owns the first two; the
 * rest are set by the reviewer once box build grows a platform face. Text + Zod rather
 * than a pgEnum for the reason `documents.kind` is: the set is still being discovered
 * and a new value must not cost a migration.
 */
export const BOX_BUILD_SECTION_STATUSES = [
  'draft',
  'submitted',
  'under_review',
  'approved',
  'changes_requested',
] as const;
export type BoxBuildSectionStatus = (typeof BOX_BUILD_SECTION_STATUSES)[number];

/**
 * Where ONE vendor stands on ONE requirement section.
 *
 * Deliberately separate from `BOX_BUILD_SECTION_STATUSES` above, which is the section's own
 * state as the CUSTOMER's form sees it. A box build RFQ goes to several vendors at once and
 * each reviews the same section independently — Elecbits may approve `enclosure` while
 * another vendor asks for changes on it — so a verdict cannot live on the section row. One
 * row per (vendor, section) carries it instead.
 *
 * `pending_review` is the state a section is in before its vendor has opened it;
 * `under_review` is the reviewer having started. Text + Zod rather than a pgEnum for the
 * reason the section statuses are: the set is still settling.
 */
export const BOX_BUILD_SECTION_REVIEW_STATUSES = [
  'pending_review',
  'under_review',
  'approved',
  'rejected',
  'changes_requested',
] as const;
export type BoxBuildSectionReviewStatus =
  (typeof BOX_BUILD_SECTION_REVIEW_STATUSES)[number];

export const DEFAULT_BOX_BUILD_SECTION_REVIEW_STATUS: BoxBuildSectionReviewStatus =
  'pending_review';

/**
 * One change a vendor has asked the customer for, on one section. `open` is the ask still
 * standing; the vendor moves it to `approved` once the customer's edit satisfies it, or
 * `rejected` if the ask is dropped. Only an `open` request blocks approving the section.
 */
export const BOX_BUILD_CHANGE_REQUEST_STATUSES = [
  'open',
  'approved',
  'rejected',
] as const;
export type BoxBuildChangeRequestStatus =
  (typeof BOX_BUILD_CHANGE_REQUEST_STATUSES)[number];

export const DEFAULT_BOX_BUILD_CHANGE_REQUEST_STATUS: BoxBuildChangeRequestStatus =
  'open';

/** How many change requests one vendor may have on one section — a bound on the list,
 *  not a rule about review. Keeps an accidental loop from filling the table. */
export const MAX_BOX_BUILD_CHANGE_REQUESTS_PER_SECTION = 50;

/**
 * What one row of `boxbuild_requirement_queries` is.
 *
 * `question` is a gap Elecbits found reviewing the customer's requirement files ("TG value?",
 * "MPNs missing for J14") that the customer answers in text, files or both. `slot_note` is the
 * customer's own text left against a checklist file slot in place of the file ("drill data is
 * in films A41/A42"). One table because both are "something said about the requirements,
 * reviewed by Elecbits", read on one screen; the kind is what decides who may write which field.
 */
export const BOX_BUILD_REQUIREMENT_QUERY_KINDS = ['question', 'slot_note'] as const;
export type BoxBuildRequirementQueryKind =
  (typeof BOX_BUILD_REQUIREMENT_QUERY_KINDS)[number];

/**
 * Where a requirement query stands. `open` waits on the customer, `answered` on Elecbits, and
 * `resolved` is Elecbits accepting the answer. `withdrawn` is Elecbits taking a question back
 * rather than deleting it, so the customer's answer to it is not lost. A slot note starts life
 * `answered`: the note IS the answer. Text + Zod, not a pgEnum, as the review statuses are.
 */
export const BOX_BUILD_REQUIREMENT_QUERY_STATUSES = [
  'open',
  'answered',
  'resolved',
  'withdrawn',
] as const;
export type BoxBuildRequirementQueryStatus =
  (typeof BOX_BUILD_REQUIREMENT_QUERY_STATUSES)[number];

/**
 * What kind of answer a question asks for. It only steers the UI (which input to put first):
 * the server accepts text OR files whatever this says, because "here is why there is no file"
 * must always be a possible answer.
 */
export const BOX_BUILD_REQUIREMENT_RESPONSE_KINDS = [
  'text',
  'file',
  'text_or_file',
] as const;
export type BoxBuildRequirementResponseKind =
  (typeof BOX_BUILD_REQUIREMENT_RESPONSE_KINDS)[number];

export const DEFAULT_BOX_BUILD_REQUIREMENT_RESPONSE_KIND: BoxBuildRequirementResponseKind =
  'text_or_file';

/** The moves Elecbits makes on a query. The transitions each allows are in
 *  boxbuild.queries.flow.ts, next to the rule that applies them. */
export const BOX_BUILD_REQUIREMENT_QUERY_ACTIONS = [
  'resolve',
  'reopen',
  'withdraw',
] as const;
export type BoxBuildRequirementQueryAction =
  (typeof BOX_BUILD_REQUIREMENT_QUERY_ACTIONS)[number];

/**
 * One line of `boxbuild_requirement_query_events`, the append-only history of a query. Written
 * in the same transaction as the change it records, because there is no `audit_log` table here
 * (dropped in migration 0002) and a question's back-and-forth is exactly what someone will ask
 * about later. `deleted` and `note_removed` outlive the row they describe.
 */
export const BOX_BUILD_REQUIREMENT_QUERY_EVENT_TYPES = [
  'raised',
  'edited',
  'answered',
  'resolved',
  'reopened',
  'withdrawn',
  'noted',
  'note_removed',
  'deleted',
] as const;
export type BoxBuildRequirementQueryEventType =
  (typeof BOX_BUILD_REQUIREMENT_QUERY_EVENT_TYPES)[number];

/** How many queries (questions and slot notes together) one project may hold — a bound on the
 *  table, not a rule about review, so a script raising questions in a loop cannot fill it. */
export const MAX_BOX_BUILD_REQUIREMENT_QUERIES_PER_PROJECT = 500;

/**
 * Who executes a stage — the "By Elecbits / By Customer" toggle on every stage form.
 * 'hybrid' is a third real state, not a rounding of the other two: Component Sourcing
 * splits one BOM into an Elecbits-procured half and a customer-supplied half, and each
 * half carries its own alternates policy. Only that stage offers it today.
 */
export const BOX_BUILD_HANDLED_BY = ['elecbits', 'customer', 'hybrid'] as const;
export type BoxBuildHandledBy = (typeof BOX_BUILD_HANDLED_BY)[number];

/**
 * Price lines for a box-build quote: always all eight, in display order.
 *
 * Each requirement section maps to one billable service (for example,
 * `firmware` → `firmware_programming`). This is an explicit lookup, not a
 * name conversion.
 *
 * This is a pg enum because adding a billable category changes the platform's
 * offerings and invoice vocabulary. Lines belong to one quote, not projects.
 */
export const BOX_BUILD_LINE_KINDS = [
  'component_procurement',
  'pcb_fabrication',
  'pcb_assembly',
  'firmware_programming',
  'enclosure_manufacturing',
  'product_assembly',
  'testing_validation',
  'packaging_logistics',
] as const;
export type BoxBuildLineKind = (typeof BOX_BUILD_LINE_KINDS)[number];

/**
 * Where a box build costing sheet (one SKU's quote workbook) stands. `calculation` is the only
 * editable stage; `checking` waits on a checker; `checked` may be sent to the customer; `sent` is
 * in the quote currently forwarded. The moves between them are boxbuild.costing.flow.ts.
 */
export const BOX_BUILD_COSTING_STAGES = [
  'calculation',
  'checking',
  'checked',
  'sent',
] as const;
export type BoxBuildCostingStage = (typeof BOX_BUILD_COSTING_STAGES)[number];

/**
 * The history line each costing sheet change writes to `boxbuild_costing_events`, in the same
 * transaction as the change. `unsent` is a sheet a later send left out of the quote: it drops back
 * to `checked` rather than claiming to be in a quote the customer no longer has.
 */
export const BOX_BUILD_COSTING_EVENT_KINDS = [
  'created',
  'saved',
  'submitted',
  'checkApproved',
  'checkSentBack',
  'reopened',
  'sent',
  'unsent',
  'deleted',
] as const;
export type BoxBuildCostingEventKind = (typeof BOX_BUILD_COSTING_EVENT_KINDS)[number];

/** The checks the server runs on a costing sheet (boxbuild.costing.checks.ts), in display order. */
export const BOX_BUILD_COSTING_AUTO_CHECK_KEYS = [
  'recompute',
  'pricesPresent',
  'firmness',
  'barePcb',
  'fxRate',
  'volume',
  'attrition',
  'rateCard',
  'conversion',
  'margin',
  'nre',
  'openItems',
  'categoryTieOut',
] as const;
export type BoxBuildCostingAutoCheckKey =
  (typeof BOX_BUILD_COSTING_AUTO_CHECK_KEYS)[number];

/** The checklist a checker ticks by hand; every one must be ticked to approve a sheet. */
export const BOX_BUILD_COSTING_MANUAL_CHECK_KEYS = [
  'inputs',
  'bom',
  'pcb',
  'conversion',
  'buildUp',
  'nre',
  'costDown',
  'openItems',
] as const;
export type BoxBuildCostingManualCheckKey =
  (typeof BOX_BUILD_COSTING_MANUAL_CHECK_KEYS)[number];

export const BOX_BUILD_COSTING_CHECK_STATUSES = ['pass', 'warn', 'fail'] as const;
export type BoxBuildCostingCheckStatus =
  (typeof BOX_BUILD_COSTING_CHECK_STATUSES)[number];

export const BOX_BUILD_COSTING_CHECK_VERDICTS = ['approved', 'sentBack'] as const;
export type BoxBuildCostingCheckVerdict =
  (typeof BOX_BUILD_COSTING_CHECK_VERDICTS)[number];

/** How many costing sheets one vendor org may keep on one project — a bound on the table (four
 *  SKUs is a big project), so a client creating sheets in a loop cannot fill it. */
export const MAX_BOX_BUILD_COSTING_SHEETS_PER_PROJECT = 50;

/**
 * The history line each assembly SOP change writes to `boxbuild_assembly_sop_events`, in the same
 * transaction as the change. A save covers the first one too (its payload says `created`), since
 * creating the working copy and replacing it are the same act: storing the document whole.
 */
export const BOX_BUILD_ASSEMBLY_SOP_EVENT_KINDS = [
  'saved',
  'issued',
  'withdrawn',
  'deleted',
] as const;
export type BoxBuildAssemblySopEventKind =
  (typeof BOX_BUILD_ASSEMBLY_SOP_EVENT_KINDS)[number];

/**
 * Where a box build client quote's working copy stands. Every save leaves it `draft`; approving
 * the revision makes it `approved`, and only an approved revision can be published to the
 * customer (boxbuild.clientQuote.service.ts).
 */
export const BOX_BUILD_CLIENT_QUOTE_STAGES = ['draft', 'approved'] as const;
export type BoxBuildClientQuoteStage = (typeof BOX_BUILD_CLIENT_QUOTE_STAGES)[number];

/**
 * The history line each client quote change writes to `boxbuild_client_quote_events`, in the same
 * transaction as the change. A save covers the first one too (its note says `created`), as the
 * assembly SOP's does. `feedbackSaved` is the customer's: their feedback on the published copy,
 * written with the revision they saw.
 */
export const BOX_BUILD_CLIENT_QUOTE_EVENT_KINDS = [
  'saved',
  'approved',
  'published',
  'withdrawn',
  'deleted',
  'feedbackSaved',
] as const;
export type BoxBuildClientQuoteEventKind =
  (typeof BOX_BUILD_CLIENT_QUOTE_EVENT_KINDS)[number];

/**
 * The reports a vendor publishes to the customer beside its client quote, one of each per
 * (project, vendor org): the BOM analysis, the VA/VE proposal, the costing, the market benchmark,
 * the project timeline, and the record of a build already made — its as-built BOM and its
 * production record (boxbuild.clientReport.service.ts). Stored as the `kind` column and used as
 * the path segment, so they stay URL-safe.
 */
export const BOX_BUILD_CLIENT_REPORT_KINDS = [
  'bom_analysis',
  'vave',
  'costing',
  'benchmark',
  'timeline',
  'bom_record',
  'production_record',
] as const;
export type BoxBuildClientReportKind = (typeof BOX_BUILD_CLIENT_REPORT_KINDS)[number];

/**
 * The history line each client report change writes to `boxbuild_client_report_events`, in the
 * same transaction as the change. A save publishes, so there is no separate `saved`.
 */
export const BOX_BUILD_CLIENT_REPORT_EVENT_KINDS = ['published', 'withdrawn'] as const;
export type BoxBuildClientReportEventKind =
  (typeof BOX_BUILD_CLIENT_REPORT_EVENT_KINDS)[number];

/**
 * The vendor's own records of a box build, which the customer never reads: the sourcing journey,
 * with its suppliers, prices and customs papers, and the index of every source document
 * (boxbuild.vendorRecord.service.ts). One of each per (project, vendor org); stored as the `kind`
 * column and used as the path segment.
 */
export const BOX_BUILD_VENDOR_RECORD_KINDS = ['sourcing', 'documents'] as const;
export type BoxBuildVendorRecordKind = (typeof BOX_BUILD_VENDOR_RECORD_KINDS)[number];

/**
 * Where one unit stands in the traced build (boxbuild.traceability.service.ts). A unit that
 * left the line is `dispatched`; one boxed and waiting, `packed`; one still moving through the
 * stations, `in_progress`; one that stopped on a failure, `failed`; one written off, `scrapped`.
 */
export const BOX_BUILD_TRACE_UNIT_STATUSES = [
  'dispatched',
  'packed',
  'in_progress',
  'failed',
  'scrapped',
] as const;
export type BoxBuildTraceUnitStatus = (typeof BOX_BUILD_TRACE_UNIT_STATUSES)[number];

/**
 * A unit's result at one station: tested `pass` or `fail`; `done` for a step with no verdict (a
 * flash, a label print); `pending` when the station has no record of it yet; `skipped` when the
 * step does not apply to it.
 */
export const BOX_BUILD_TRACE_STAGE_STATUSES = [
  'pass',
  'fail',
  'done',
  'pending',
  'skipped',
] as const;
export type BoxBuildTraceStageStatus = (typeof BOX_BUILD_TRACE_STAGE_STATUSES)[number];

/** How a project was closed without the platform's production flow; one way for now. */
export const BOX_BUILD_CLOSURE_MODES = ['executed_offline'] as const;
export type BoxBuildClosureMode = (typeof BOX_BUILD_CLOSURE_MODES)[number];

/**
 * The history line each change to a build's record writes to `boxbuild_record_events`, in the
 * same transaction as the change: a vendor record saved, the traced stations set, a batch of
 * cartons or of units saved, the project closed.
 */
export const BOX_BUILD_RECORD_EVENT_KINDS = [
  'vendor_record_saved',
  'trace_setup_saved',
  'trace_cartons_saved',
  'trace_units_saved',
  'closure_saved',
  'closure_withdrawn',
] as const;
export type BoxBuildRecordEventKind = (typeof BOX_BUILD_RECORD_EVENT_KINDS)[number];

// --- PCB assembly ----------------------------------------------------------
// Option sets for the New PCB Assembly form. All of these live inside jsonb groups
// on assembly_projects (or in a text column whose value set isn't settled yet), so
// they're enforced by Zod at the boundary — promote one to a pgEnum only when it
// becomes a column something filters on.

// `build_type` and `assembled_pcb_delivery_lead_time` deliberately have NO option
// set here: both are free text end to end (text column, z.string()) until their
// value sets are agreed — see docs/12 §12.1–2 for the candidates.

export const ASSEMBLY_TYPES = ['smt_only', 'tht_only', 'mixed'] as const;
export type AssemblyType = (typeof ASSEMBLY_TYPES)[number];

export const ASSEMBLY_SIDES = ['top', 'bottom', 'both'] as const;
export type AssemblySide = (typeof ASSEMBLY_SIDES)[number];

// Conformal coating materials. 'custom' is one of the form's own options, not an
// escape hatch with its own spec field — an unusual material is described in the
// thickness field or the project notes.
export const COATING_TYPES = [
  'silicone',
  'acrylic',
  'urethane',
  'epoxy',
  'parylene',
  'custom',
] as const;
export type CoatingType = (typeof COATING_TYPES)[number];

// Who sources the components. 'customer' means they arrive with the parts, so
// nothing is quoted; 'hybrid_procurement' splits the BOM between both sides.
// Quoting isn't wired for any of these yet — the value is captured, not acted on.
export const BOM_PROVIDERS = ['elecbits', 'customer', 'hybrid_procurement'] as const;
export type BomProvider = (typeof BOM_PROVIDERS)[number];

export const COMPLIANCE_STANDARDS = [
  'rohs',
  'reach',
  'ul',
  'ite',
  'fcc',
  'green_required',
] as const;
export type ComplianceStandard = (typeof COMPLIANCE_STANDARDS)[number];

// Declared component-count bands. The buckets the form currently renders overlap
// (100-300 vs 200-500) — see the open question in docs/12; they're stored verbatim
// so fixing the UI list doesn't strand old rows. 'custom' carries an exact count.
export const ASSEMBLY_COMPONENT_COUNT_BUCKETS = [
  'none',
  '<50',
  '50-100',
  '100-300',
  '200-500',
  '500+',
] as const;
export type AssemblyComponentCountBucket =
  (typeof ASSEMBLY_COMPONENT_COUNT_BUCKETS)[number];

export const SOLDER_PASTE_TYPES = ['leaded', 'lead_free'] as const;
export type SolderPasteType = (typeof SOLDER_PASTE_TYPES)[number];

// Automated optical inspection coverage: every board, a sample, or none.
export const AOI_LEVELS = ['full', 'sample', 'none'] as const;
export type AoiLevel = (typeof AOI_LEVELS)[number];

export const WORKMANSHIP_STANDARDS = [
  'ipc_class_1',
  'ipc_class_2',
  'ipc_class_3',
  'customer_spec',
] as const;
export type WorkmanshipStandard = (typeof WORKMANSHIP_STANDARDS)[number];

export const PACKAGING_TYPES = [
  'anti_static_bag',
  'foam_insert_box',
  'blister_tray',
  'custom',
] as const;
export type PackagingType = (typeof PACKAGING_TYPES)[number];

export const SHIPPING_METHODS = ['standard', 'express'] as const;
export type ShippingMethod = (typeof SHIPPING_METHODS)[number];

// The physical form a COMPONENT is supplied in — what an inventory row's stock and price
// hang off (inventory_item_packagings.packaging). A separate set from PACKAGING_TYPES
// above, which is how a finished ASSEMBLY is boxed for shipping; the two are different
// questions about different objects and must not be merged.
//
// A real pg enum, so the database itself rejects a spelling the app never agreed to.
// Closed with no catch-all: every value names a real, orderable form, so a form that isn't
// listed is added here with a migration rather than being hidden behind a bucket nothing
// can price or reorder from. When the automatic dispatch path lands it must map the
// distributor's own string ("Digi-Reel®", "Tape & Reel (TR)") onto these at the boundary
// rather than storing it raw.
export const COMPONENT_PACKAGING_TYPES = [
  'cut_tape',
  'tape_and_reel',
  'partial_reel',
  'tray',
  'tube',
  'bulk',
  'bag',
  'box',
] as const;
export type ComponentPackagingType = (typeof COMPONENT_PACKAGING_TYPES)[number];

// Enrichment lifecycle of a BOM line — also its work-queue state (a worker claims
// 'pending' rows, moves them to 'fetching', then settles them). Fixed, small set,
// so it's a real DB enum (unlike supplier_offers.source, which stays open TEXT).
export const ENRICHMENT_STATUSES = [
  'pending', // queued, not yet claimed
  'fetching', // a worker owns it right now
  'sourced', // confirmed + priced; component_id is set
  /*
   * Nothing automatic is coming for this line. TWO causes, told apart by the project's
   * `bom_type` rather than by a second status value:
   *   - `electrical`: no provider has this MPN (fake, typo, obsolete) — don't retry
   *   - `mechanical` / `other`: nobody ever looked, because there is no catalogue to look in.
   *     Set at write time; a vendor quotes these by hand.
   * Terminal either way, which is why both reach it: the worker will not claim it, the orphan
   * sweep ignores it, and it does not block a quote being frozen.
   */
  'no_source',
  'failed', // transient error (API down/timeout) — safe to retry
  /*
   * Priced somewhere else, by somebody else — the worker must never claim it.
   *
   * A project shared with the platform vendor is copied, and it is the COPY that gets sourced;
   * the price then crosses back as the platform vendor's own offer (note 40). So the
   * original's lines are not work for this queue — but they are not finished either: a vendor
   * really is quoting them, and the customer's progress screen should say so.
   *
   * Set when the line is created, in the same transaction, so there is no window in which the
   * worker could claim it first. `pending` would be claimed; any settled status would show the
   * customer a project that looks finished and has no prices.
   */
  'awaiting_quote',
] as const;
export type EnrichmentStatus = (typeof ENRICHMENT_STATUSES)[number];

export const DEFAULT_ENRICHMENT_STATUS: EnrichmentStatus = 'pending';

/** Somebody else is pricing this line — see the enum. Named so the two places that set it
 *  cannot drift onto different strings. */
export const AWAITING_QUOTE_STATUS: EnrichmentStatus = 'awaiting_quote';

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
// The distributors whose APIs price a line automatically, with no person involved. Each is also
// a value of OFFER_SOURCES below — the same shape FAB_QUOTE_PROVIDERS has for fabrication.
export const OFFER_PROVIDER_SOURCES = ['digikey', 'mouser'] as const;
export type OfferProviderSource = (typeof OFFER_PROVIDER_SOURCES)[number];

// Where a frozen offer came from — HOW the price was obtained, not whose it is
// (`bom_quote_offers.quoted_by_org_id` says that, and a distributor offer belongs to elecbits,
// so the two are independent):
//
//   digikey / mouser  an API returned it, automatically, with no author
//   vendor            a member or owner of the quoting org typed it
//   offline_vendor    it reached the customer through elecbits' sourcing copy, from a vendor
//                     who quotes by hand rather than through an API
//
// `offline_vendor` therefore appears ONLY on a mirror, and only when the price it mirrors was
// typed by a person. A mirror of an automatic price keeps the provider's name, because that is
// still how the number was obtained. Same three meanings as FAB_QUOTE_SOURCES and
// ASSEMBLY_QUOTE_SOURCES.
export const OFFER_SOURCES = [
  ...OFFER_PROVIDER_SOURCES,
  'vendor',
  'offline_vendor',
] as const;

/**
 * Was this price fetched from a provider's API rather than typed by a person?
 *
 * The question a mirror has to answer: an automatic price keeps its provider name on the
 * customer's project, a hand-typed one becomes 'offline_vendor'. Takes a plain string so a row
 * read back from the database can be tested without being cast first.
 */
export const isAutomaticPrice = (source: string): source is OfferProviderSource =>
  (OFFER_PROVIDER_SOURCES as readonly string[]).includes(source);
export type OfferSource = (typeof OFFER_SOURCES)[number];

// The fab API providers, each of which is also a value of FAB_QUOTE_SOURCES below.
export const FAB_QUOTE_PROVIDERS = ['jlcpcb'] as const;
export type FabQuoteProviderSource = (typeof FAB_QUOTE_PROVIDERS)[number];

// Where a fab offer's price came from: an API provider (automated, no membership), 'vendor' for
// a person's own quote, or 'offline_vendor' for elecbits' mirror, on the customer's project, of
// a quote one of its own vendors gave on its sourcing copy.
export const FAB_QUOTE_SOURCES = [
  ...FAB_QUOTE_PROVIDERS,
  'vendor',
  'offline_vendor',
] as const;
export type FabQuoteSource = (typeof FAB_QUOTE_SOURCES)[number];

// Where an assembly offer's price came from. 'vendor' is a person's own quote; 'ghp' is GHP's
// instant quote (automated, no membership); 'offline_vendor' is elecbits' mirror, on the
// customer's project, of a quote one of its own vendors gave on its sourcing copy.
export const ASSEMBLY_QUOTE_SOURCES = ['vendor', 'ghp', 'offline_vendor'] as const;
export type AssemblyQuoteSource = (typeof ASSEMBLY_QUOTE_SOURCES)[number];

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

// The anchor columns that locate a BOM's header row. Every BOM needs `quantity`; the column
// that identifies a line depends on the kind of BOM — `mpn` for an electrical or mechanical
// one, `itemName` for Other Materials, which is identified by name.
export const BOM_HEADER_KEYS = ['mpn', 'quantity', 'itemName'] as const;
export type BomHeaderKey = (typeof BOM_HEADER_KEYS)[number];

/** Scan only the first N rows for the header — it's always near the top of a BOM. */
export const BOM_HEADER_SEARCH_LIMIT = 200;

// Header detection matches on TOKENS, not whole normalized strings: a header cell is
// split into lowercase alphanumeric tokens (see bom.parser.ts), so word order,
// punctuation, trailing dots, and extra words don't matter and there's no exhaustive
// alias list to maintain. These are the signal tokens the classifier keys on.

// A cell is the QUANTITY column if any of its tokens is one of these.
export const BOM_QUANTITY_TOKENS = [
  'qty',
  'quantity',
  'quantities',
  'qnty',
  'quantitiy', // common misspelling, kept intentionally
  'count',
  'units',
  'nos',
  'pcs',
  'pieces',
] as const;

// A cell is the MPN column if it has one of these standalone tokens (each means
// "part number" on its own), or a 'part' token together with a number token below.
export const BOM_MPN_STANDALONE_TOKENS = ['mpn', 'pn'] as const;

// The "number" half of the MPN rule: a 'part' token next to any of these is an MPN
// header ("part number", "mfr part no", "vendor part #" -> '#' folds to 'number').
export const BOM_MPN_NUMBER_TOKENS = ['number', 'no', 'num', 'nbr', 'id'] as const;

// A cell is the ITEM NAME column if it is just "Name", or has a 'name' token together with one
// of these ("Item Name", "Material Name", "Product Name"), or is one of them glued to 'name'
// ("itemname"). Nothing wider: "Manufacturer Name" or "Vendor Name" is not the item.
export const BOM_ITEM_NAME_TOKENS = ['item', 'material', 'product'] as const;

// --- Payments & commerce ------------

// The payment provider behind a payment — the swappable seam (like DbClient). Razorpay
// today; a new provider is a migrated addition, not a loose string.
export const PAYMENT_PROVIDERS = ['razorpay'] as const;
export type PaymentProvider = (typeof PAYMENT_PROVIDERS)[number];

// A payment's lifecycle (forward-only; the webhook is authoritative). Terminal:
// captured (then refunds), failed, cancelled, refunded.
export const PAYMENT_STATUSES = [
  'created', // our record made; Razorpay order created
  'pending', // payment attempt in progress
  'authorized', // authorized, not yet captured
  'captured', // money captured — the success state
  'failed', // provider reported failure
  'cancelled', // user/system cancelled
  'refunded', // fully refunded
  'partially_refunded', // some amount refunded
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

// An order's LIFECYCLE: is this agreement still running? Money and goods are separate axes
// below — one enum could not say "fully paid, half shipped" (docs/28 §3.1).
//
// `awaiting_payment`, `partially_paid`, `paid` and `fulfilled` were the money and goods values
// this used to carry. They are GONE, not deprecated: Postgres has no DROP VALUE, so the migration
// recreates the type — column to text, rows mapped to `open`, type dropped and rebuilt with these
// five, cast back — which is also why the partial unique index over `status` is dropped and
// restored around it. The alternative was leaving four values nothing writes, and a narrowed
// second list for code to remember to use instead; a type that cannot express a dead state is
// worth one careful migration.
export const ORDER_STATUSES = [
  'draft', // checkout has not completed; nothing is payable
  'open', // live: payable, and goods may be allocated
  'closed', // paid AND received, or short-closed (docs/28 §13.0 I/J)
  'cancelled',
  'expired',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

// The MONEY axis, driven by `amount_paid` against the installment schedule.
export const ORDER_PAYMENT_STATUSES = ['unpaid', 'partially_paid', 'paid'] as const;
export type OrderPaymentStatus = (typeof ORDER_PAYMENT_STATUSES)[number];

// The GOODS axis, recomputed from the shipments of an order after every transition. `received`
// is inspection, not delivery — closing depends on it (docs/28 §13.0 I).
export const ORDER_FULFILMENT_STATUSES = [
  'unfulfilled',
  'partially_dispatched',
  'dispatched',
  'partially_delivered',
  'delivered',
  'partially_received',
  'received',
] as const;
export type OrderFulfilmentStatus = (typeof ORDER_FULFILMENT_STATUSES)[number];

// WHEN goods may leave, relative to money — frozen on the order at checkout (docs/28 D3).
// `on_delivery`: never blocked, the two schedules run independently (D11). `before_dispatch`:
// the coverage gate in §7.1 refuses a dispatch whose value `amount_paid` does not yet cover.
// Compared by VALUE, never by `payment_status` — `partially_paid` is true after ₹1 and after 90%.
export const ORDER_RELEASE_RULES = ['on_delivery', 'before_dispatch'] as const;
export type OrderReleaseRule = (typeof ORDER_RELEASE_RULES)[number];

// v1 default (D3): `before_dispatch` waits for a commercial term the vendor profile does not
// carry — it has only `paymentAdvancePct` / `paymentAfterDeliveryPct`, neither of which says
// "this consignment may not leave until it is paid for".
export const DEFAULT_ORDER_RELEASE_RULE: OrderReleaseRule = 'on_delivery';

// Why an order closed (docs/28 §13.0 J). `short_closed` is the interesting one: quantity was
// abandoned rather than delivered, so it explains why Σ shipped < Σ ordered on a closed order.
export const ORDER_CLOSED_REASONS = ['completed', 'short_closed', 'superseded'] as const;
export type OrderClosedReason = (typeof ORDER_CLOSED_REASONS)[number];

// An installment (the payable portion) lifecycle.
export const INSTALLMENT_STATUSES = [
  'pending',
  'awaiting_payment',
  'paid',
  'cancelled',
] as const;
export type InstallmentStatus = (typeof INSTALLMENT_STATUSES)[number];

// Whether an installment is a pure money split or a service-phase milestone.
export const INSTALLMENT_KINDS = ['financial', 'milestone'] as const;
export type InstallmentKind = (typeof INSTALLMENT_KINDS)[number];

// The kind of an order/invoice line — not every line is a service (fees, shipping,
// discounts coexist). A discount is a negative-amount line.
export const LINE_TYPES = [
  'service',
  'fee',
  'shipping',
  'discount',
  'adjustment',
] as const;
export type LineType = (typeof LINE_TYPES)[number];

// The services a line/order can be for. A new service is a migrated addition AND must
// register its checkout (+ fulfilment) handlers in checkout.registry.ts.
export const SERVICE_TYPES = [
  'component_sourcing',
  'pcb_assembly',
  'pcb_fabrication',
  'boxbuild',
] as const;
export type ServiceType = (typeof SERVICE_TYPES)[number];

// The services a VENDOR can offer, one per `vendor_service_offerings` row. Distinct from
// SERVICE_TYPES above, which is what the platform SELLS — a vendor may do sheet metal or
// logistics without either ever being an orderable service. Closed on purpose: the key is
// what the offering is filed under, so a typo would create a category nothing can find.
export const VENDOR_SERVICE_CATEGORIES = [
  'component_sourcing',
  'pcb_fabrication',
  'assembly_ems',
  'mechanical_electromech',
  'enclosure',
  'consumables',
  'equipments',
  'battery',
  'logistics',
  'packaging',
  'testing_aero_defence',
  'other',
] as const;
export type VendorServiceCategory = (typeof VENDOR_SERVICE_CATEGORIES)[number];

// Where a vendor's profile stands with the platform's KYC review. `not_submitted` is every
// vendor org's starting point, including one with no profile row yet; a vendor save moves it to
// `submitted` (shown as "pending"); the platform answers `verified` or `rejected` (with a remark
// the vendor is shown). A rejected or verified profile the vendor edits goes back to `submitted`.
export const VENDOR_VERIFICATION_STAGES = [
  'not_submitted',
  'submitted',
  'verified',
  'rejected',
] as const;
export type VendorVerificationStage = (typeof VENDOR_VERIFICATION_STAGES)[number];

/** Bound for the platform's rejection remark — enough to list what needs fixing. */
export const VENDOR_PLATFORM_REMARK_MAX_LENGTH = 2000;

// A receipt acknowledges money received — one per captured payment (each settled
// installment). `payment_receipt` is the only kind today.
export const RECEIPT_TYPES = ['payment_receipt'] as const;
export type ReceiptType = (typeof RECEIPT_TYPES)[number];

// --- Dispatch (docs/28) ------------

// A consignment's LIFECYCLE — who may act on it next. `received` is the customer's
// inspection, and the terminal state a completed order is closed from; `returned` is a
// consignment that came back undelivered, whose quantity goes back to what is left to ship.
export const SHIPMENT_STATUSES = [
  'draft',
  'ready_to_dispatch',
  'dispatched',
  'delivered',
  'received',
  'returned',
  'cancelled',
] as const;
export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];

// Where the box is, per the carrier — NOT the lifecycle above. A dispatched shipment moves
// through these on its own while `status` stays `dispatched`, so "where is it" and "who may
// act" never have to be answered by one column. Every provider's own vocabulary is mapped
// onto this list before an event is stored, so the frontend learns one set however many
// carriers are integrated.
export const SHIPMENT_TRACKING_STATUSES = [
  'not_dispatched',
  'picked_up',
  'in_transit',
  'out_for_delivery',
  'delivery_attempted',
  'delayed',
  'exception', // damaged, lost, held at customs — needs a human either side
  'delivered',
  'returned_to_origin',
] as const;
export type ShipmentTrackingStatus = (typeof SHIPMENT_TRACKING_STATUSES)[number];

// Who reported an event. `carrier` rows are the ones carrying a provider event id, which is
// what makes a redelivered webhook or an overlapping poll a no-op.
export const SHIPMENT_EVENT_SOURCES = [
  'vendor',
  'carrier',
  'customer',
  'platform',
] as const;
export type ShipmentEventSource = (typeof SHIPMENT_EVENT_SOURCES)[number];

/*
 * The paperwork that travels with a consignment (docs/40).
 *
 * Three, because three is what a dispatch actually needs: the challan the goods move on, the
 * e-way bill the portal issues, and the tax invoice the accounting system cuts. The rest of the
 * list this block once reserved — packing list, certificate of conformance, test report, proof
 * of delivery — is added when something asks for it, not before.
 */
export const SHIPMENT_DOCUMENT_KINDS = [
  'delivery_challan',
  'e_way_bill',
  'tax_invoice',
  // The carton sticker we print and put on the boxes (docs/46). The second kind we ISSUE
  // rather than receive, which is why `shipment_documents_generated_kind` had to stop naming
  // the challan as the only one we are allowed to produce.
  'shipping_label',
] as const;
export type ShipmentDocumentKind = (typeof SHIPMENT_DOCUMENT_KINDS)[number];

/**
 * The kinds we produce ourselves, as opposed to the ones that can only arrive as a file.
 *
 * The code half of the `shipment_documents_generated_kind` CHECK: a generated row is one of
 * the kinds we issue. Kept beside the list it filters so adding a fourth role makes the
 * question "do we issue this?" unavoidable.
 */
export const GENERATED_SHIPMENT_DOCUMENT_KINDS = [
  'delivery_challan',
  'shipping_label',
] as const;

/**
 * The kinds a vendor may ATTACH a file for.
 *
 * Everything the platform does not produce itself, which today is everything except the
 * shipping label: the label is rendered, filed and re-rendered by the server, so an upload into
 * that slot would be a second answer to a question the server already answers — and it would be
 * replaced by the next `ready` or `dispatch` anyway.
 *
 * A challan IS here despite being one we can issue, because a challan cut OUTSIDE this system is
 * an ordinary attachment.
 */
export const UPLOADABLE_SHIPMENT_DOCUMENT_KINDS = [
  'delivery_challan',
  'e_way_bill',
  'tax_invoice',
] as const;

/**
 * Is this consignment leaving the country? A DECLARATION, not a derivation (docs/46 decision 6).
 *
 * `shipTo.country !== shipFrom.country` looks free, but international changes which documents
 * are legally required — a commercial invoice and a shipping bill rather than an e-way bill —
 * and a customs officer may act on it. Something an officer acts on is not inferred from the
 * casing of a free-text field, which live data already has four spellings of.
 */
export const SHIPMENT_TYPES = ['national', 'international'] as const;
export type ShipmentType = (typeof SHIPMENT_TYPES)[number];

/**
 * How the goods travel, in the e-way bill portal's own vocabulary.
 *
 * Aligned to the government's master codes list (road 1, rail 2, air 3, sea 4) because the
 * portal is the one place this is legally consumed, and a value that merely looks sensible to
 * us would need translating at the boundary — which is a place for the two to disagree.
 * `courier` has no code of its own; it travels as road.
 *
 * Source: https://docs.ewaybillgst.gov.in/apidocs/master-codes-list.html
 */
export const SHIPMENT_TRANSPORT_MODES = [
  'road',
  'rail',
  'air',
  'sea',
  'courier',
] as const;
export type ShipmentTransportMode = (typeof SHIPMENT_TRANSPORT_MODES)[number];

/*
 * Where the file came from. Only the challan is ours to issue — an e-way bill is numbered by the
 * government portal and a tax invoice by the accounting system, so generating either here would
 * put a second source of truth under a legal number.
 */
export const SHIPMENT_DOCUMENT_SOURCES = ['uploaded', 'generated'] as const;
export type ShipmentDocumentSource = (typeof SHIPMENT_DOCUMENT_SOURCES)[number];

/*
 * Printed on a challan as "Challan Type": why goods are on a truck when nobody has bought them.
 *
 * It cannot be derived. Five samples for testing and five thousand against a purchase order are
 * identical in the data; the difference is intent, and only the person issuing the challan knows
 * it — so it is asked for on the issue form and stored.
 */
export const DELIVERY_CHALLAN_PURPOSES = [
  'supply',
  'job_work',
  'sale_on_approval',
  'sales_return',
  'line_sales',
  'knocked_down_supply',
  'exhibition_or_fairs',
  'own_use',
  'export',
  'recipient_not_known',
  'others',
] as const;
export type DeliveryChallanPurpose = (typeof DELIVERY_CHALLAN_PURPOSES)[number];

// What became of a rejected quantity (docs/28 D9). v1 re-ships, so a rejection sits at
// `pending_replacement` until the replacement consignment is received (`replaced`).
// `pending_credit` is where a quantity the vendor cannot re-ship waits for refunds and credit
// notes to exist; `written_off` is the customer letting it go.
export const SHIPMENT_ITEM_RESOLUTIONS = [
  'pending_replacement',
  'replaced',
  'pending_credit',
  'written_off',
] as const;
export type ShipmentItemResolution = (typeof SHIPMENT_ITEM_RESOLUTIONS)[number];

// --- Inward (receiving) ---

/**
 * A receipt's lifecycle at the receiving dock — the mirror of SHIPMENT_STATUSES, seen from
 * the other end of the same truck.
 *
 * `expected` is created the moment the vendor dispatches, so the gate has something to
 * search for before anything arrives. `in_progress` is gate entry done: the DC matched and
 * the material now sits in the IQC quarantine area, which is NOT store stock. `verified`
 * means documents, per-line identity and quantities are all checked and a GRN can be cut;
 * `completed` means it was. A real enum, not text: this is a state machine the service
 * branches on, and each transition is a different permission.
 */
export const INWARD_STATUSES = [
  'expected',
  'in_progress',
  'verified',
  'completed',
  'cancelled',
] as const;
export type InwardStatus = (typeof INWARD_STATUSES)[number];

export const DEFAULT_INWARD_STATUS: InwardStatus = 'expected';

/**
 * How the receipt came to exist. `dispatch` is the ordinary path — the vendor marked a
 * consignment dispatched and the backend created the expected receipt from it. `manual` is
 * the escape hatch for a truck that turns up with no dispatch record behind it, because the
 * gate must never be blocked by the vendor's data entry.
 *
 * Worth its own column rather than being inferred from a null `shipment_id`: a manual receipt
 * can be linked to its consignment afterwards, and the fact that it was UNPLANNED still has
 * to survive that link — it is what the receiving-discipline report counts.
 */
export const INWARD_SOURCES = ['dispatch', 'manual'] as const;
export type InwardSource = (typeof INWARD_SOURCES)[number];

export const DEFAULT_INWARD_SOURCE: InwardSource = 'dispatch';

/**
 * WHOSE material this is — and therefore what may happen to it after IQC.
 *
 * `purchase` is material we bought: it passes inspection and becomes our stock. `free_issue` is
 * the customer's own material sent in for us to build with (the hybrid arm of box-build
 * component sourcing) — it is inspected identically but it is NOT ours, so it must never reach
 * `inventory_items`, or the vendor face would start quoting parts the org does not own.
 *
 * A closed enum precisely because it decides that branch. `return` and `rework` are the obvious
 * next members; they are left out until something posts them, since a value nothing writes is a
 * branch nothing tests.
 */
export const INWARD_KINDS = ['purchase', 'free_issue'] as const;
export type InwardKind = (typeof INWARD_KINDS)[number];

export const DEFAULT_INWARD_KIND: InwardKind = 'purchase';

/**
 * What a vendor return note asks the vendor for. Both send the goods back; `replacement` also
 * asks for new pieces in their place. The note is paperwork only — the stock left `rejected` when
 * the NCR's return-to-vendor disposition was posted — so the type changes the wording printed
 * on the page, not anything in the ledger.
 */
export const VENDOR_RETURN_NOTE_TYPES = ['return', 'replacement'] as const;
export type VendorReturnNoteType = (typeof VENDOR_RETURN_NOTE_TYPES)[number];

/**
 * The three pieces of paper a delivery is checked against at the gate, and the whole set —
 * there is no fourth, which is why it is an enum rather than free text like `documents.kind`.
 *
 * Two of them arrive WITH the truck and are filed as uploads: the vendor's delivery challan and
 * their invoice. `purchase_order` is the odd one and the reason this list is not simply "the
 * files attached to a receipt": our PO is already on the platform, so there is nothing to
 * upload. What is recorded for it is only the gate person's assertion that what turned up
 * matches what we ordered — which is why `inward_documents.document_id` is nullable and a
 * CHECK ties the null to exactly this member.
 */
export const INWARD_DOCUMENT_KINDS = [
  'delivery_challan',
  'invoice',
  'purchase_order',
] as const;
export type InwardDocumentKind = (typeof INWARD_DOCUMENT_KINDS)[number];

/**
 * What the delivery came in, as the gate records it. Decides which other fields make sense: a
 * courier or a hand delivery has no driver to note.
 */
export const INWARD_VEHICLE_TYPES = [
  'truck',
  'mini_truck',
  'tempo',
  'van',
  'two_wheeler',
  'courier',
  'hand_delivery',
  'other',
] as const;
export type InwardVehicleType = (typeof INWARD_VEHICLE_TYPES)[number];

/**
 * The state of the packages as they come off the vehicle. Anything but `good` is recorded at the
 * gate, before the goods are ours, because damage found later is far harder to put on the vendor
 * or the transporter — so it also raises a `damage` discrepancy.
 */
export const INWARD_PACKAGE_CONDITIONS = ['good', 'damaged', 'wet', 'opened'] as const;
export type InwardPackageCondition = (typeof INWARD_PACKAGE_CONDITIONS)[number];

/** What a gate photo shows. */
export const INWARD_PHOTO_KINDS = ['driver', 'vehicle', 'package'] as const;
export type InwardPhotoKind = (typeof INWARD_PHOTO_KINDS)[number];

/**
 * The one document the gate may not wave through. An invoice is what the receipt is later
 * reconciled and paid against, and chasing it after the truck has gone is the case this
 * refuses to allow — see `gateEntrySchema`, which requires it on the way in.
 */
export const REQUIRED_INWARD_DOCUMENT_KIND: InwardDocumentKind = 'invoice';

/**
 * Categories of discrepancy that can be flagged during receipt unloading (Gate) or
 * item counting & verification (Store).
 */
export const INWARD_DISCREPANCY_CATEGORIES = [
  'shortage',
  'excess',
  'damage',
  'mpn_mismatch',
  'mislabeled',
  'doc_mismatch',
] as const;
export type InwardDiscrepancyCategory = (typeof INWARD_DISCREPANCY_CATEGORIES)[number];

/**
 * Lifecycle status of an inward discrepancy note.
 *   open     active issue recorded during receiving; blocks GRN issue to stock.
 *   resolved issue investigated, acknowledged or reconciled; clears block.
 */
export const INWARD_DISCREPANCY_STATUSES = ['open', 'resolved'] as const;
export type InwardDiscrepancyStatus = (typeof INWARD_DISCREPANCY_STATUSES)[number];

export const DEFAULT_INWARD_DISCREPANCY_STATUS: InwardDiscrepancyStatus = 'open';

/**
 * WHAT a received line physically is. Lives on the LINE, not on the receipt, because one
 * consignment routinely holds bare boards and the parts that go on them — a header-level
 * material type would be wrong the first time a vendor packs a mixed carton.
 *
 * It decides the inspection recipe and where an accepted quantity may be posted: a reel is
 * sampled to AQL and lands on an `inventory_item_packagings` row, a panel of boards is checked
 * against a fab drawing and has no packaging at all. That difference is the only reason the
 * column exists, which is why the list stops at the two kinds whose handling actually diverges
 * today.
 *
 * Enclosures, mechanical parts and consumables are NOT members yet, deliberately — the same
 * discipline INWARD_KINDS applies to `return`/`rework`: a value nothing writes is a branch
 * nothing tests. Until one of those flows exists they arrive as NULL, which is honest
 * (unclassified) rather than mislabelled, and adding a value later is one ALTER TYPE.
 */
export const MATERIAL_KINDS = ['component', 'pcb', 'solder_paste'] as const;
export type MaterialKind = (typeof MATERIAL_KINDS)[number];

/**
 * What a received line is SHOWN as. The stored kind, plus `mechanical` and `other` for a line from
 * a sourcing project whose BOM is Mechanical or Other.
 *
 * Derived on read rather than stored: those lines are ordered as component sourcing and stored
 * as `component`, which keeps them on the component checklist without a new enum value, while
 * the screens can still say what they really are.
 */
export const MATERIAL_TYPES = [...MATERIAL_KINDS, 'mechanical', 'other'] as const;
export type MaterialType = (typeof MATERIAL_TYPES)[number];

/**
 * WHAT a quantity counts. Deliberately NOT prefixed for one table: a unit is the same fact on a
 * receipt line, a GRN line and an issue slip, and the moment two of them spell pieces differently
 * ('pcs' vs 'PCS' vs 'nos') no report can add them up.
 *
 * An enum rather than the loose `text` that `invoice_items.unit` still carries. That one is a
 * BILLING label printed on a document, where an odd value is cosmetic; a receiving
 * unit is arithmetic — it decides whether 500 received against 500 ordered is a match — so an
 * unrecognised one has to be impossible rather than storable.
 *
 * Two values, matching the two live MATERIAL_KINDS and the same discipline: a unit nothing counts
 * in is a conversion nothing tests. Weight and volume units arrive with the first flow that
 * receives material measured that way — and when they do they must be the BASE unit of their
 * dimension (`g` not `kg`, `ml` not `l`), because quantities in this chain are integers: 2.5 kg
 * cannot be stored, 2500 g can, so offering the larger unit would invite a value that silently
 * truncates.
 *
 * NOT members, on purpose: `reel`, `tray`, `tube`, `cut_tape`. Those are PACKAGING — the form the
 * material is supplied in, already carried by `component_packaging` — and they answer a different
 * question. Two reels of 5,000 is `10000 pcs` with packaging `reel`, never `2 reel`, or the piece
 * count needed to satisfy a BOM disappears behind a box count.
 */
export const UNITS_OF_MEASURE = ['pcs', 'panel'] as const;
export type UnitOfMeasure = (typeof UNITS_OF_MEASURE)[number];

/**
 * Lifecycle of a GRN, and it is short because a GRN is a DOCUMENT rather than a workflow.
 *
 *   draft     lines are still being cut and no label has been printed; freely editable.
 *   issued    the number has been spoken aloud and labels are stuck on physical packages. From
 *             here a correction is a new row or a cancellation, never an edit — a printed label
 *             sitting in a bin cannot be silently re-pointed at different material.
 *   cancelled raised in error, a duplicate or against the wrong receipt. The row survives so the
 *             number is never reused.
 *
 * No `posted` member: whether an accepted quantity has reached `inventory_items` is a fact about
 * STOCK, not about this document, and holding it here would make the status a lie the moment one
 * line of five has been posted.
 */
export const GRN_STATUSES = ['draft', 'issued', 'cancelled'] as const;
export type GrnStatus = (typeof GRN_STATUSES)[number];

export const DEFAULT_GRN_STATUS: GrnStatus = 'draft';

// --- PAYMENTS PHASE 2 (invoices / refunds) — re-enable later ---
// Invoice kind: proforma (PI, pre-payment, given to the customer) or GST tax invoice
// (post-payment). Both are rows in the invoices table.
// export const INVOICE_TYPES = ['proforma', 'tax_invoice'] as const;
// export type InvoiceType = (typeof INVOICE_TYPES)[number];
//
// export const INVOICE_STATUSES = ['issued', 'cancelled'] as const;
// export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];
//
// export const REFUND_STATUSES = ['created', 'processed', 'failed'] as const;
// export type RefundStatus = (typeof REFUND_STATUSES)[number];
// --- end PHASE 2 ---

// The kinds of address an org keeps in the `addresses` table: 'registered' is the
// company's legal/registered office (one per org), 'shipping' is a delivery address
// (many), 'facility' is where a site or a building physically stands — a plant gate is
// not a ship-to by nature, and filing it as one would put it in every delivery picker.
// The registered BILLING address is separate — it lives on billing_profiles.
// Type-specific extras live in the `details` jsonb. The value names the address's role,
// not who points at it: which plant an address belongs to is `plants.address_id`, and a
// factory that is also the GST place of business is legitimately 'registered'.
// Adding a kind is a generated `ALTER TYPE … ADD VALUE` migration, so it is cheap but
// not free — which is the reason there is no catch-all 'other' to sweep them into.
export const ADDRESS_TYPES = ['registered', 'shipping', 'facility'] as const;
export type AddressType = (typeof ADDRESS_TYPES)[number];

// Document number series — each an independent, gap-free counter in number_sequences.
// PHASE 1 issues only order numbers; the invoice/receipt/credit-note series are PHASE 2.
export const NUMBER_SEQUENCE_KINDS = [
  'order',
  'receipt', // one per captured payment (settled installment)
  'shipment', // one per consignment — SHP/2026-27/0045
  // No `inward` kind: a receipt is issued by whoever RECEIVES, not by the platform as seller,
  // so it is numbered per-org from `inward_number_sequences` (see db/schema/inward.ts).
  // --- PAYMENTS PHASE 2 (re-enable later) ---
  // 'proforma', // the PI
  // 'invoice', // the GST tax invoice
  // 'credit_note',
] as const;
export type NumberSequenceKind = (typeof NUMBER_SEQUENCE_KINDS)[number];

// --- Facilities: plants, warehouses and the storage tree (docs/32) ---

/**
 * The things an org numbers for ITSELF, each an independent per-org counter in
 * `org_code_sequences`. Distinct from NUMBER_SEQUENCE_KINDS above, which are the documents
 * the platform issues as the seller: those are one series shared by everyone, these start
 * at 1 inside every org and mean nothing outside it.
 *
 * One kind PER LEVEL, not one for "storage location": each level is numbered in its own
 * series, so a site reads BIN-000412 rather than LOC-000412 and a storekeeper can tell from
 * the code alone what kind of thing a label names.
 *
 * `container` is in the same list without being a level of that tree: a tray is numbered by
 * the org, in its own series, for exactly the reason the levels are — the code is what gets
 * printed on the carrier and scanned off it. What makes it not a level is that it MOVES, which
 * is a property of the table, not of the counter.
 */
export const ORG_CODE_SEQUENCE_KINDS = [
  'plant',
  'warehouse',
  'zone',
  'aisle',
  'rack',
  'shelf',
  'bin',
  'container',
  // The two commercial documents an ORG issues under its own name: a customer raises the PO, the
  // vendor issues the PI. They are here, beside the shelves, because the question the table
  // answers is the same one — "what is this org's next number for X?" — and not in the
  // platform-wide `number_sequences`, which is for documents the PLATFORM issues as seller. A
  // shared series would also tell every customer how many POs the others have raised, since the
  // number is printed on the document.
  //
  // Unlike every kind above them, these two RESTART each FINANCIAL year: see
  // FY_STAMPED_ORG_CODE_KINDS.
  'po',
  'pi',
  // ONE counter per org across every family (series ''), printed `EL-Res-0000001`,
  // `EL-PCB-0000002`: the org's frozen short code, the family, the number. The old
  // `CPN-EL-000001` codes had one counter per item type (series `component` / `pcb` /
  // `enclosure`); those rows are left in place and no longer read. Stock postings are their
  // own kind, printed `STX-EL-000001`.
  'material',
  'stock_transaction',
  // The paper that travels with rejected goods going back to their vendor, printed
  // `RTN-EL-000001`. Tagged like a material code because it leaves the building: the org letters
  // tell the vendor whose return it is when several customers send them boxes.
  'vendor_return_note',
  // The paper the goods physically move on, printed `EL-DC-26-0001` (docs/40). Org letters
  // first, like a return note and for the same reason: a challan LEAVES THE BUILDING and is
  // read at a gate by people who have never seen this system. Restarts each financial year.
  'delivery_challan',
] as const;
export type OrgCodeSequenceKind = (typeof ORG_CODE_SEQUENCE_KINDS)[number];

/**
 * Which kinds draw a NEW series every FINANCIAL year, and so number `PO-2026-27-00023` rather
 * than `BIN-000412`.
 *
 * The distinction is about what the code names and who asks for it back. A bin is numbered once
 * and keeps that number for as long as the shelf exists — a bin does not belong to a year at all,
 * and restarting its counter each year would put two different bins under one label. A purchase
 * order belongs to a set of books: the question asked of it is "all POs of FY 2026-27", for a
 * filing or an audit, and the series is what answers it in one query. See docs/00-rules.md §8.
 *
 * Everything not in this set stores `NO_SERIES` and keeps one counter for ever.
 */
export const FY_STAMPED_ORG_CODE_KINDS = new Set<OrgCodeSequenceKind>([
  'po',
  'pi',
  'delivery_challan',
]);

/**
 * The prefix a kind's first allocation writes onto its counter row. Only ever read when a
 * series is created: afterwards the stored prefix wins, so an org that renames its scheme
 * keeps the codes already printed on its walls.
 */
export const ORG_CODE_PREFIXES: Record<OrgCodeSequenceKind, string> = {
  plant: 'PLT-',
  warehouse: 'WH-',
  zone: 'ZN-',
  aisle: 'AI-',
  rack: 'RK-',
  shelf: 'SH-',
  bin: 'BIN-',
  container: 'CNT-',
  // Trailing hyphen like every prefix above, because the series follows it: `PO-2026-27-00023`.
  // See docs/00-rules.md §8 for why a commercial document carries the FINANCIAL year while a
  // quality record (NCR, CAPA, DISC) carries the calendar one.
  po: 'PO-',
  pi: 'PI-',
  // Not printed: `allocateMaterialCode` composes the code from the org letters and the family,
  // and stores the org letters as this counter's prefix. Kept so the record stays total.
  material: 'CPN-',
  stock_transaction: 'STX-',
  vendor_return_note: 'RTN-',
  // Not printed: `allocateDeliveryChallanNumber` composes the number from the org letters, the
  // tag and the short financial year, and stores that whole head as this counter's prefix.
  delivery_challan: 'DC-',
};

/** Zero-padding width for a generated code's numeric part — PLT-001, WH-002, BIN-001. */
export const ORG_CODE_PAD_WIDTH = 3;

/**
 * And for the year-stamped documents — PO-2026-27-00023. Five rather than three because that is
 * what NCR-2026-00021, CAPA-2026-00008 and DISC-2026-00012 already print, and these are read on
 * the same screens: a PO-2026-27-023 beside an NCR-2026-00021 looks like one of the two is wrong.
 *
 * It puts a PO number at exactly 16 characters, which is the ceiling CGST Rule 46(b) sets for an
 * invoice series — worth knowing before anyone lengthens the prefix or the pad.
 */
export const ORG_DOCUMENT_PAD_WIDTH = 5;

/**
 * And for a delivery challan — `EL-DC-26-0001`. Four, not five, and a two-digit year rather than
 * the full pair, because this number is read off paper at a loading bay and copied by hand into
 * the receiving org's system. Every character is one more chance to mistype it.
 *
 * Four digits allows 9,999 consignments in one financial year from one org. The whole number is
 * 13 characters, comfortably inside the 16 that CGST Rule 46(b) allows a document series.
 */
export const CHALLAN_PAD_WIDTH = 4;

/**
 * Lifecycle of a plant, and of a warehouse. Two values today, and an enum rather than a
 * boolean because a site's state is not binary: `commissioning`, `mothballed` and `closed`
 * are real states these will have to carry, and each is one value added here instead of a
 * second flag column nobody remembers to read.
 *
 * Neither is ever deleted — stock, GRNs and audit rows reference a facility forever — so
 * this status is the ONLY retirement mechanism.
 *
 * Separate enums for the two on purpose: their lifecycles will diverge (a plant may be
 * `commissioning`; a building inside one has no such state), and sharing a single type
 * would force every future plant state onto warehouses.
 */
export const PLANT_STATUSES = ['active', 'disabled'] as const;
export type PlantStatus = (typeof PLANT_STATUSES)[number];

export const DEFAULT_PLANT_STATUS: PlantStatus = 'active';

export const WAREHOUSE_STATUSES = ['active', 'disabled'] as const;
export type WarehouseStatus = (typeof WAREHOUSE_STATUSES)[number];

export const DEFAULT_WAREHOUSE_STATUS: WarehouseStatus = 'active';

// No warehouse-nesting depth ceiling here, because warehouses do not nest yet: a building
// stands in a plant or in no plant of ours, full stop. Nesting one store inside another is
// designed in docs/32 §3.5 but not confirmed, and the constant only means something once the
// column and the service rules that bound it exist.

/**
 * Retirement for anything in the storage grid — a zone, an aisle, a rack, a shelf, a bin. ONE
 * status shared by all five tables, because they retire for the same reason and in the same
 * way: a crushed rack or a bin behind a new partition wall is taken OUT OF SERVICE, never
 * deleted, since stock history and printed labels name it forever.
 *
 * `disabled` has to mean "nothing new may be put here", which is a service rule on every
 * put-away path rather than a filter on a list — the same open question as a disabled plant.
 */
export const STORAGE_LOCATION_STATUSES = ['active', 'disabled'] as const;
export type StorageLocationStatus = (typeof STORAGE_LOCATION_STATUSES)[number];

export const DEFAULT_STORAGE_LOCATION_STATUS: StorageLocationStatus = 'active';

// --- Containers: the movable carriers that travel through the grid (docs/32 §5) ---

/**
 * Retirement for a carrier — two values, for the same reason as the grid above: a cracked tray
 * or a reel sent back to the supplier leaves service, and `disabled` is the only way out
 * because receiving history names the container material arrived in.
 *
 * There is deliberately no separate `condition` vocabulary (damaged / quarantined /
 * cleaning_required) yet. It would only earn its keep once put-away can REFUSE against it, and
 * until then a damaged tray is `disabled` with the reason in `note` — the same reasoning that
 * keeps warehouse nesting out of `facilities.ts` until the rules that bound it exist.
 *
 * What KIND of carrier a container is does NOT live here: the kinds are rows in the platform-wide
 * `packagings` list, so a container names one by id (see db/schema/containers.ts).
 */
export const CONTAINER_STATUSES = ['active', 'disabled'] as const;
export type ContainerStatus = (typeof CONTAINER_STATUSES)[number];

export const DEFAULT_CONTAINER_STATUS: ContainerStatus = 'active';

// --- Units of measure: the per-org UOM master ---

/**
 * What DIMENSION a unit measures. An enum rather than free text because this column is the only
 * thing that can ever answer "may this quantity become that one": `g` and `kg` share a
 * dimension, `g` and `pcs` do not, so a conversion table added later pairs rows BY CATEGORY
 * instead of re-deriving the pairing from symbols nobody validated.
 *
 * `packaging` is the uncomfortable member and it is here deliberately. A reel, a tray and a tube
 * are how material ARRIVES, and UNITS_OF_MEASURE above argues at length that they must never be
 * a stock quantity — two reels of 5,000 is `10000 pcs` with packaging `reel`, never `2 reel`, or
 * the piece count a BOM needs disappears behind a box count. The category exists so a
 * COMMERCIAL line ("we buy 2 reels") can name one, and so the rule that a receiving or stock
 * quantity may NOT is a check on `category` rather than a hard-coded list of code strings each
 * flow has to keep in step.
 *
 * `set` and `assembly` stay separate rather than collapsing into one grouping value: a set is a
 * bundle sold together with no structure, an assembly has a BOM beneath it, and a report that
 * adds the two together is wrong in a way nobody notices.
 *
 * `area` and `time` are additions to what the UOM form first drew, and both are things this
 * business already sells in. Bare fabrication is priced per square decimetre or square inch, and
 * laminate, stencil foil and solder mask are bought by area — without the dimension those units
 * would have to file themselves under `length`, which is exactly the pairing a conversion must
 * never make. `time` covers the hours that `invoice_items.unit` already names in its own
 * comment (engineering, NRE, rework, machine time) and the days or months
 * `grn_packages.shelf_life_unit` records as free text.
 *
 * Deliberately NOT members: `currency` (money is its own system — integer minor units plus a
 * currency code, never a UOM), `temperature` and `percent` (neither is a quantity OF anything, so
 * nothing is ever ordered, received or invoiced in them).
 */
export const UOM_CATEGORIES = [
  'quantity',
  'weight',
  'length',
  'area',
  'volume',
  'time',
  'packaging',
  'set',
  'assembly',
  'service',
] as const;
export type UomCategory = (typeof UOM_CATEGORIES)[number];

/**
 * Retirement for a unit — and the reason the form's "Active" checkbox is stored as an enum. A
 * UOM is named by order lines, invoices and receipts forever, so it is never deleted: disabling
 * one stops NEW references and leaves every historical line reading exactly as it was printed.
 * An enum rather than a boolean for the usual reason: `deprecated` (still readable, warn on
 * pick) is the next state this will need, and that is one value here instead of a second flag.
 */
export const UOM_STATUSES = ['active', 'disabled'] as const;
export type UomStatus = (typeof UOM_STATUSES)[number];

export const DEFAULT_UOM_STATUS: UomStatus = 'active';

/**
 * --- Catalogue requests ---
 *
 * The platform owns both catalogues — the units and the packagings — so an organization that needs
 * an entry it does not see asks for it, and staff decide. ONE request table serves both: the ask is
 * the same conversation either way, and staff work one queue.
 */
export const CATALOGUE_KINDS = ['uom', 'packaging'] as const;
export type CatalogueKind = (typeof CATALOGUE_KINDS)[number];

/**
 * Where a request stands. `approved` means the entry now exists (the request names it); `rejected`
 * carries the reason the org is shown. Neither is reversible — a rejected idea that comes back is a
 * new request, with its own reason.
 */
export const CATALOGUE_REQUEST_STATUSES = ['pending', 'approved', 'rejected'] as const;
export type CatalogueRequestStatus = (typeof CATALOGUE_REQUEST_STATUSES)[number];

/** Bound for the requester's reason and the platform's rejection reason — a sentence or two. */
export const CATALOGUE_REQUEST_REASON_MAX_LENGTH = 500;

/**
 * --- Moisture sensitivity levels (the `global_msl_levels` list) ---
 *
 * How long a part may sit on the factory floor once its dry bag is opened, before it has to be
 * baked. The set is not ours: J-STD-020 classifies a part, J-STD-033 gives the floor life, and
 * both are published standards — so this is a reference list, seeded with what the standard says,
 * not a vocabulary each company invents.
 *
 * It is a LIST rather than loose text on `components` because something has to read it: IQC has to
 * answer "bake before use, and for how long" from the level alone, and `MSL3`, `msl 3` and
 * `3 (168 Hours)` are three spellings of one answer.
 */
export const MSL_LEVEL_STATUSES = ['active', 'disabled'] as const;
export type MslLevelStatus = (typeof MSL_LEVEL_STATUSES)[number];

/** Derived from the name, which already carries the prefix: 'MSL 5A' becomes `msl-5a`. */
export const MSL_CODE_SLUG_MAX_LENGTH = 32;

/** Bounds shared by the request schemas and the table's CHECK constraints. */
export const MSL_NAME_MAX_LENGTH = 40;
export const MSL_FLOOR_LIFE_MAX_LENGTH = 120;
export const MSL_DESCRIPTION_MAX_LENGTH = 500;
/** What a supplier sent, kept verbatim beside the level we resolved it to. */
export const MSL_RAW_MAX_LENGTH = 100;

/**
 * --- Document kinds (the `global_document_kinds` table) ---
 *
 * What a file IS to a person — a BOM, a KYC paper, a certification — as one platform-wide list
 * every organization labels its files from, so the Documents screens can filter on it. A
 * `documents` row keeps the code in `kind` (what the filter matches) and a frozen
 * `{ id, code, name }` in `kind_snapshot` (what it reads as, even once the kind is withdrawn).
 *
 * Retirement, not deletion, as with the other lists: a withdrawn kind leaves the picker, and every
 * file labelled with it keeps its label.
 */
export const DOCUMENT_KIND_STATUSES = ['active', 'disabled'] as const;
export type DocumentKindStatus = (typeof DOCUMENT_KIND_STATUSES)[number];

/** Derived from the name in snake_case: 'Test report' becomes `test_report`. */
export const DOCUMENT_KIND_CODE_MAX_LENGTH = 40;

/** Bounds shared by the request schemas and the table's CHECK constraints. */
export const DOCUMENT_KIND_NAME_MAX_LENGTH = 60;
export const DOCUMENT_KIND_DESCRIPTION_MAX_LENGTH = 300;

/** What a general document is labelled when its uploader picks nothing. */
export const DEFAULT_DOCUMENT_KIND = 'other';

/**
 * --- Packaging (the `packagings` table) ---
 *
 * What a quantity ARRIVES in, kept apart from the units it is counted in. A unit is a fixed
 * amount — a kilogram is a kilogram — while a box is a container: one holds 100, the next 50, so a
 * packaging only means something with a pack size beside it. Mixing the two would let a line read
 * "2 box" and leave nobody able to say how many pieces that is.
 *
 * ONE flat list, with no `component` / `shipment` split on the row. The same physical form sits on
 * both sides — a box supplies parts and ships finished assemblies, and so does a bag — so a split
 * would force either an arbitrary choice or two rows under invented names. What narrows the picker
 * is the column doing the asking (a component line, a packing list), not a label on the row. If a
 * form ever belongs to one side only, that is when a `kind` earns its place.
 *
 * This table supersedes the `component_packaging` and `packaging_type` pg enums above, which are
 * NOT repointed yet — that is a data migration per table, done when the lines that name them move.
 */
/** Retirement, never deletion — a receipt from last March names the packaging it arrived in. */
export const PACKAGING_STATUSES = ['active', 'disabled'] as const;
export type PackagingStatus = (typeof PACKAGING_STATUSES)[number];

/** Derived from the name, exactly as a UOM code is: 'Cut Tape' becomes `pkg-cut-tape`. */
export const PACKAGING_CODE_PREFIX = 'pkg-';
export const PACKAGING_CODE_SLUG_MAX_LENGTH = 48;

/**
 * Bounds shared by the request schemas and the table's CHECK constraints. The symbol is the name
 * lower-cased, so it is bounded the same way rather than by the tighter unit-symbol rule: a UOM
 * symbol is an abbreviation printed beside a number (`kg`), while a packaging's is the form's own
 * name in a line of text ("on 2 reels").
 */
export const PACKAGING_NAME_MAX_LENGTH = 60;
export const PACKAGING_SYMBOL_MAX_LENGTH = 60;
export const PACKAGING_DESCRIPTION_MAX_LENGTH = 500;

/**
 * A UOM's code is DERIVED from its name, never typed: 'Nos' becomes `uom-nos`, 'Square Feet'
 * becomes `uom-square-feet`. Lower-case and slugged, so the same unit entered by two people
 * cannot land as `NOS` and `uom-nos`, and the prefix is what keeps the value self-describing in
 * the places it ends up bare — a CSV column, a label, a log line.
 *
 * Derivation is one-way. The code is a primary key other rows will point at, so it is frozen at
 * creation and does NOT follow a later rename (see `uoms.code`).
 */
export const UOM_CODE_PREFIX = 'uom-';

/** How much of a long name the slug keeps. Bounded so the code stays printable and indexable,
 *  which matters more than round-tripping a name nobody types in full. */
export const UOM_CODE_SLUG_MAX_LENGTH = 48;

/** Bounds shared by the request schemas and the table's CHECK constraints, so the database
 *  cannot reject a value the boundary accepted. */
export const UOM_NAME_MAX_LENGTH = 60;
export const UOM_SYMBOL_MAX_LENGTH = 16;
export const UOM_DESCRIPTION_MAX_LENGTH = 500;

// No `decimal_precision` here, and none on the table. Every quantity column in the system is an
// `integer` today (`order_items.quantity`, `invoice_items.quantity`, the inward and GRN lines),
// so the only value it could hold is 0 — it would be a promise the database cannot keep, and the
// column belongs in the change that makes those quantities `numeric`, not before it.

// Money is stored in integer minor units (paise); this is the default currency.
export const DEFAULT_PAYMENT_CURRENCY = 'INR';

// The currency an offer's price is assumed to be in when the source didn't record one —
// our distributors (DigiKey/Mouser) quote in USD by default.
export const DEFAULT_OFFER_CURRENCY = 'USD';

// Smallest chargeable order/installment amount, in minor units of the ORDER's currency. Below
// this the provider rejects the charge (Razorpay's INR floor is 100 paise = ₹1).
//
// Total over `Currency` on purpose: orders are billed in the currency they were quoted in, so a
// new currency must state its own floor rather than inherit the rupee one — the map fails to
// compile until it does. See docs/12.
export const MIN_CHARGE_AMOUNT_MINOR: Record<Currency, number> = {
  INR: 100, // ₹1
  USD: 100, // $1 — above Razorpay's international floor, and a sane smallest instalment.
};

// Most parts a single order may be split into. Bounds the installment rows one checkout can
// create, and is the SAME number the preview reports as `maxInstallments` — a preview that
// advertised more than the request schema accepts would be offering a split that 400s.
export const MAX_INSTALLMENTS = 12;

// Upper bound on billable lines in a single checkout — a DoS guard on request size, not a
// domain limit. Generous for real electronics BOMs; bump if a legitimate BOM exceeds it.
export const MAX_CHECKOUT_LINES = 1000;

// The five columns a valid Pick & Place (centroid) file must expose; used to locate the
// header row — a header is the first row that carries ALL of them. Matched on TOKENS, same
// as the BOM, so the user can label them anything ("Center-X(mm)", "RefDes", "Rot", "Side").
export const PNP_HEADER_KEYS = [
  'designator',
  'centerX',
  'centerY',
  'rotation',
  'layer',
] as const;
export type PnpHeaderKey = (typeof PNP_HEADER_KEYS)[number];

/** Scan only the first N rows for the P&P header — it's always near the top of the file. */
export const PNP_HEADER_SEARCH_LIMIT = 200;

// A cell is the DESIGNATOR column if any of its tokens is one of these ("Designator",
// "RefDes"/"REFDES", "Reference", "Ref", "Component").
export const PNP_DESIGNATOR_TOKENS = [
  'designator',
  'refdes',
  'reference',
  'ref',
  'des',
  'component',
] as const;

// A cell is the ROTATION column if any of its tokens is one of these ("Rotation", "Rot",
// "Angle", "Orientation").
export const PNP_ROTATION_TOKENS = [
  'rotation',
  'rot',
  'rotate',
  'angle',
  'orientation',
  'orient',
] as const;

// A cell is the LAYER column if any of its tokens is one of these ("Layer", "Side").
export const PNP_LAYER_TOKENS = ['layer', 'side'] as const;

// Center X / Center Y carry no token list: they're matched on an isolated axis token
// ('x' / 'y') in the parser, so "Center X" / "Mid Y" / "PosX" / bare "X" all resolve — see
// classifyHeaderCell in pnp.parser.ts.

// --- Submissions (feedback to the Elecbits team) ----------------------------
export const SUBMISSION_STATUSES = ['open', 'closed'] as const;
export type SubmissionStatus = (typeof SUBMISSION_STATUSES)[number];
export const DEFAULT_SUBMISSION_STATUS: SubmissionStatus = 'open';

// --- Incoming Quality Control (IQC) -----------------------------------------
export const IQC_INSPECTION_METHODS = ['sample_based', '100_percent'] as const;
export type IqcInspectionMethod = (typeof IQC_INSPECTION_METHODS)[number];

export const IQC_PARAMETER_TYPES = [
  'pass_fail',
  'numeric_measurement',
  'text_result',
  'document_verification',
] as const;
export type IqcParameterType = (typeof IQC_PARAMETER_TYPES)[number];

export const IQC_PARAMETER_APPLIES_TO = ['all', 'resistor', 'capacitor'] as const;
export type IqcParameterAppliesTo = (typeof IQC_PARAMETER_APPLIES_TO)[number];

export const IQC_SEVERITY_CLASSES = ['critical', 'major', 'minor'] as const;
export type IqcSeverityClass = (typeof IQC_SEVERITY_CLASSES)[number];

export const IQC_INSPECTION_LEVELS = [
  'I',
  'II',
  'III',
  'S-1',
  'S-2',
  'S-3',
  'S-4',
] as const;
export type IqcInspectionLevel = (typeof IQC_INSPECTION_LEVELS)[number];

export const IQC_TASK_STATUSES = [
  'awaiting_iqc',
  'in_progress',
  'pending_approval',
  'reinspection_requested',
  'approved',
  'rejected',
] as const;
export type IqcTaskStatus = (typeof IQC_TASK_STATUSES)[number];

export const IQC_ENTITY_TYPES = ['setting', 'checklist', 'aql_plan', 'task'] as const;
export type IqcEntityType = (typeof IQC_ENTITY_TYPES)[number];

export const IQC_AUDIT_EVENT_TYPES = [
  'setting_updated',
  'checklist_created',
  'checklist_updated',
  'checklist_published',
  'checklist_deactivated',
  'checklist_reactivated',
  'checklist_deleted',
  'aql_plan_created',
  'aql_plan_updated',
  'aql_plan_deactivated',
  'aql_plan_reactivated',
  'aql_plan_deleted',
  'task_created',
  'task_assigned',
  'task_started',
  'task_submitted',
  'task_approved',
  'task_rejected',
  'task_reinspection_requested',
  'task_cancelled',
  'sample_updated',
] as const;
export type IqcAuditEventType = (typeof IQC_AUDIT_EVENT_TYPES)[number];

/* ------------------------------------------------------------------------- *
 * Inventory — the item master and the stock ledger
 * ------------------------------------------------------------------------- */

/**
 * RoHS compliance, as a classification rather than a boolean. `exempt` is a real third
 * answer under EU 2011/65/EU — a part may contain a restricted substance under a named
 * exemption and still be legal to fit — and collapsing it into "non compliant" would
 * block a build that is perfectly shippable. `unknown` is distinct from a NULL column:
 * it records that somebody looked and could not find out.
 */
export const ROHS_STATUSES = ['compliant', 'non_compliant', 'exempt', 'unknown'] as const;
export type RohsStatus = (typeof ROHS_STATUSES)[number];

/**
 * Retirement for an item or an item type. Never deletion: an item is named by movements,
 * lots and receipts forever, so `inactive` stops NEW references while `obsolete` records
 * that it is gone for good and must not be reordered. Two values rather than a boolean
 * because "do not pick this any more" and "this part is dead" are different instructions
 * to whoever is looking at the picker.
 */
export const ITEM_STATUSES = ['active', 'inactive', 'obsolete'] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

/**
 * How closely an item's physical units are tracked, and therefore whether a stock
 * position may exist without a lot.
 *
 *   none    a screw. One pile per bin; no batch identity to carry.
 *   lot     the default for anything bought in batches — components, boards, paste.
 *           A position MUST name a lot.
 *   serial  one row per physical unit, quantity always 1. Reserved for finished
 *           assemblies; a BARE board is lot-tracked, because boards off one panel are
 *           interchangeable and a serial belongs to a unit that has been built.
 *
 * IMMUTABLE once any movement names the item — see the guard in the stock service. The
 * test is whether a movement EXISTS, never whether current stock is above zero: a zero
 * balance does not erase the batch numbers already in the history, which a later switch
 * to `none` would orphan.
 */
export const ITEM_TRACKING_METHODS = ['none', 'lot', 'serial'] as const;
export type ItemTrackingMethod = (typeof ITEM_TRACKING_METHODS)[number];

/**
 * The quality dimension of a stock position, and the reason rejected material stays
 * VISIBLE instead of being subtracted away.
 *
 * Accepting 1,980 of 2,000 writes two positions — 1,980 `available` and 20 `rejected` —
 * not one number with a deduction applied. The 20 keep a row, a bin and a quantity, so
 * an NCR has something to point at and a concession has something to move. Subtract them
 * instead and the information is simply gone.
 *
 *   quarantine  received, not yet inspected. Where a GRN posts.
 *   available   passed inspection and issuable.
 *   on_hold     quality or commercial hold applied after acceptance.
 *   rejected    failed inspection; awaiting an NCR disposition.
 *   scrapped    terminal. Retained for history, never issuable.
 */
export const QUALITY_STATES = [
  'quarantine',
  'available',
  'on_hold',
  'rejected',
  'scrapped',
] as const;
export type QualityState = (typeof QUALITY_STATES)[number];

/**
 * A lot's own lifecycle, which is NOT the quality state of the stock in it. A lot goes
 * `expired` when its shelf life runs out whatever bin its material sits in, and `blocked`
 * when a vendor recalls the batch — both are statements about the BATCH, where
 * `quality_state` is a statement about one pile of it.
 */
export const LOT_STATUSES = ['active', 'expired', 'consumed', 'blocked'] as const;
export type LotStatus = (typeof LOT_STATUSES)[number];

/**
 * WHO OWNS a batch, which decides what may be DONE with it rather than describing it.
 *
 * `free_issue` is material the customer sent for their own project: we hold it, we never owned
 * it, and it must not be sold, valued on our books, scrapped without permission, or issued to
 * a DIFFERENT customer's project. The last rule is why ownership cannot be a bare boolean —
 * stopping it needs to know WHOSE material this is and which project it came for.
 *
 * The two values mirror `INWARD_KINDS` deliberately, but this is a SEPARATE enum: a lot
 * legitimately gains `production_output` and `opening_balance` later, and neither of those is
 * a way goods can arrive at a gate.
 */
/**
 * WHAT KIND OF THING a material is, and the discriminant its `specs` shape keys on.
 *
 * A FIXED LIST, the same for every org: adding a value is a migration. This replaced a per-org
 * `item_types` TABLE, and the trade is deliberate — the table carried policy defaults a new
 * material inherited and let an org name its own kinds, where this cannot. What it buys is that
 * two orgs' materials are comparable, and that `specs` can be validated against a closed set.
 *
 * A new value earns its place only when the thing needs DIFFERENT FIELDS or behaviour: its own
 * specs shape, IPN family or default tracking. Everything finer-grained is an org's material
 * category (`material_categories`), which needs no code. So the list stays short:
 *
 *   assembly          things built from a BOM: a PCBA, a sub-assembly, a finished product
 *   mechanical        screws, standoffs, brackets, heat sinks
 *   consumable        solder paste, flux, cleaning fluid, tape — they expire and may be hazardous
 *   packing_material  cartons, ESD bags, foam, labels. Not `packaging`: that word already means
 *                     the form a part is bought in (a reel, a tray)
 *
 * `tool` and `service` still wait for something that reads them, since an enum value that ships
 * before its consumer becomes a path nobody agreed on. A value is cheap to add and hard to remove.
 *
 * Note the granularity it does NOT have: a resistor, a capacitor and an IC are all `component`.
 */
export const MATERIAL_ITEM_TYPES = [
  'component',
  'pcb',
  'enclosure',
  'assembly',
  'mechanical',
  'consumable',
  'packing_material',
] as const;
export type MaterialItemType = (typeof MATERIAL_ITEM_TYPES)[number];

/**
 * A component's family, stored in `materials.specs.category`. A short fixed list, not the
 * distributors' own trees (thousands of leaves, and DigiKey and Mouser disagree): every one of
 * those maps down to one of these, and `Oth` holds what no rule places until someone picks.
 *
 * The values are the codes an IPN prints (`EL-Res-0000001`), so they are cased as printed.
 */
export const COMPONENT_CATEGORIES = [
  'Res',
  'Cap',
  'IC',
  'Dio',
  'Ind',
  'Trn',
  'Con',
  'Xtl',
  'Oth',
] as const;
export type ComponentCategory = (typeof COMPONENT_CATEGORIES)[number];

export const COMPONENT_CATEGORY_LABELS: Record<ComponentCategory, string> = {
  Res: 'Resistor',
  Cap: 'Capacitor',
  IC: 'Integrated circuit',
  Dio: 'Diode',
  Ind: 'Inductor',
  Trn: 'Transistor',
  Con: 'Connector',
  Xtl: 'Crystal / oscillator',
  Oth: 'Other',
};

/**
 * The family every non-component prints in its code (`EL-ASM-0000001`). A component prints its own
 * `specs.category` instead (see COMPONENT_CATEGORIES), so it has no entry here. Printed on labels,
 * so a family never changes once a material carries it.
 */
export const MATERIAL_CODE_FAMILIES: Record<
  Exclude<MaterialItemType, 'component'>,
  string
> = {
  pcb: 'PCB',
  enclosure: 'ENC',
  assembly: 'ASM',
  mechanical: 'MEC',
  consumable: 'CSM',
  packing_material: 'PKG',
};

/** Digits in a material code's number — `EL-Res-0000001`. */
export const MATERIAL_CODE_PAD = 7;

/**
 * An org's material categories (`material_categories`). Retirement, not deletion: a category is
 * printed in IPNs and named by stored materials, so `disabled` only stops NEW references.
 */
export const MATERIAL_CATEGORY_STATUSES = ['active', 'disabled'] as const;
export type MaterialCategoryStatus = (typeof MATERIAL_CATEGORY_STATUSES)[number];

/**
 * A category's code is the segment an IPN prints (`Res` in `EL-Res-0000001`), so it is kept to
 * the short letters-and-digits shape today's codes already have.
 */
export const MATERIAL_CATEGORY_CODE_PATTERN = '^[A-Za-z0-9]{2,4}$';
export const MATERIAL_CATEGORY_NAME_MAX_LENGTH = 60;
export const MATERIAL_CATEGORY_DESCRIPTION_MAX_LENGTH = 300;

/**
 * The category a part falls back to when nothing places it. It must stay usable, so it is the
 * one category an org cannot retire.
 */
export const MATERIAL_CATEGORY_FALLBACK_CODE = 'Oth';

/** The storage levels a category rule can sit on, widest first. */
export const STORAGE_RULE_LEVELS = ['zone', 'aisle', 'rack', 'shelf', 'bin'] as const;
export type StorageRuleLevel = (typeof STORAGE_RULE_LEVELS)[number];

/**
 * What a stored rule says. `only`: just the listed categories may be stored there. `any`: open,
 * even inside a mapped rack (an overflow row). "Same as the level above" is not a mode: it is the
 * absence of a rule, so the request uses `inherit` to delete one.
 */
export const STORAGE_RULE_MODES = ['only', 'any'] as const;
export type StorageRuleMode = (typeof STORAGE_RULE_MODES)[number];
/** Most categories one rule may list, and most locations one request may set. */
export const STORAGE_RULE_MAX_CATEGORIES = 50;
export const STORAGE_RULE_MAX_TARGETS = 500;

/**
 * Where a line's category came from, so a screen can tell a person's choice from the automatic
 * one: `inventory` the org's own part says so, `manual` chosen by hand on the line, `default` set
 * from the BOM's kind when the project was created (a mechanical or other-material line has no
 * catalogue part to file it by), `mapped` its distributor category maps to it, `keyword` the
 * catalogue's own words placed it, `none` nothing did and it is `Oth`.
 *
 * `inventory` outranks even `manual`, which looks backwards and is not: once a part is in the
 * org's material master its category belongs to the PART, and `setLineCategory` already refuses
 * to let a project override it (409 COMPONENT_CATEGORY_IN_INVENTORY). The read simply says what
 * the write has enforced all along — without it a screen shows a category it will not let you
 * change, and refuses with a message naming a different one.
 */
export const COMPONENT_CATEGORY_SOURCES = [
  'inventory',
  'manual',
  'default',
  'mapped',
  'keyword',
  'none',
] as const;
export type ComponentCategorySource = (typeof COMPONENT_CATEGORY_SOURCES)[number];

/** Stock-transaction numbers. One series per org, not one per posting kind. */
export const STOCK_TRANSACTION_CODE_HEAD = 'STX';

/** Digits after the org letters — `STX-EL-000001`, `RTN-EL-000001`. */
export const TAGGED_CODE_PAD = 6;

export const LOT_KINDS = ['purchase', 'free_issue'] as const;
export type LotKind = (typeof LOT_KINDS)[number];

/**
 * Why a stock transaction happened. It sits on the transaction and not on the leg,
 * because a putaway is one reason and two legs.
 *
 * Grouped by phase, and the grouping is the state machine: material enters at
 * `grn_receipt` in `quarantine`, and every later value is a MOVE between two positions
 * rather than an edit to a number.
 *
 * `use_as_is` is the only value that returns rejected material to `available`. It is a
 * concession on non-conforming goods, which is why it is a first-class reason with a
 * mandatory note rather than an adjustment someone can slip through.
 *
 * The last three are the NCR dispositions, posted when the NCR is CLOSED rather than when the
 * disposition is approved: approval decides what should happen to the material, and closing says
 * the physical work is done. Posting at approval would state in the ledger that goods had been
 * returned or scrapped while they were still sitting on the quality-hold rack.
 *
 * `sorting` is a partial `use_as_is`: the quantity found good is released and the remainder stays
 * `rejected`, awaiting its own disposition. That remainder is the point — sorting is the one
 * disposition whose outcome is two piles, and collapsing it to one would lose the bad half.
 */
export const STOCK_TRANSACTION_KINDS = [
  // Inbound. Stock begins at the GRN, not at the IQC release.
  'grn_receipt',
  'putaway',
  'opening_balance',
  'production_output',
  // The quality decision, as a move between quality states.
  'iqc_release',
  'iqc_reject',
  'use_as_is',
  'scrap',
  'return_to_vendor',
  'rework',
  'sorting',
  // Outbound.
  'issue_to_project',
  'return_from_project',
  'transfer_in',
  'transfer_out',
  // Corrections.
  'grn_cancel_reversal',
  'adjustment_gain',
  'adjustment_loss',
  'cycle_count',
] as const;
export type StockTransactionKind = (typeof STOCK_TRANSACTION_KINDS)[number];

/**
 * WHICH KIND of document caused a transaction, naming the table that `source_id` points
 * into. A pair of columns rather than one foreign key per kind, because a transaction has
 * exactly one cause and Postgres cannot point one column at five tables.
 *
 * `manual` is what makes an unsourced posting auditable: an opening balance has no GRN,
 * and the source is DECLARED rather than inferred from a null. Nothing in the service may
 * read "grn_line_id IS NULL" as "somebody typed this in".
 */
export const STOCK_SOURCE_KINDS = [
  'grn_line',
  'iqc_task',
  'project',
  'cycle_count',
  // An NCR's disposition, posted on close. The NCR is the document that authorised the move.
  'ncr',
  'manual',
  // A vendor's consignment: stock leaving on dispatch, and coming back if it is returned. The
  // shipment is the document, so one consignment's postings can be found and undone exactly.
  'shipment',
] as const;
export type StockSourceKind = (typeof STOCK_SOURCE_KINDS)[number];

/**
 * Where a stock reservation stands. A reservation is a SOFT hold: a quantity of an item set aside
 * for one project, not particular reels or bins.
 *
 *   active    holding stock now; counts against what every other project can use
 *   released  given back, by hand or because the project no longer needs it
 *   consumed  used up by the project: shipped to it
 *
 * A row leaves `active` and never returns: reserving the same item for the same project again
 * starts a new row, so a reservation's history is one unbroken story.
 */
export const STOCK_RESERVATION_STATUSES = ['active', 'released', 'consumed'] as const;
export type StockReservationStatus = (typeof STOCK_RESERVATION_STATUSES)[number];

/**
 * What one change to a reservation did, as its history row records it. `auto_released` is a
 * release the system made rather than a person, kept apart so the history says who decided.
 */
export const STOCK_RESERVATION_ACTIONS = [
  'reserved',
  'increased',
  'decreased',
  'released',
  'auto_released',
  'consumed',
] as const;
export type StockReservationAction = (typeof STOCK_RESERVATION_ACTIONS)[number];

/**
 * What a bin is FOR, as a put-away routing hint and nothing more.
 *
 * It is NEVER an eligibility input. A bin named `quality_hold` does not make its contents
 * ineligible — `stock_positions.quality_state` decides that and nothing else. The two must
 * never be inferred from one another, or "move it to the accepted rack" becomes a quality
 * decision that no inspector made.
 */
export const BIN_PURPOSES = [
  'receiving',
  'storage',
  'quality_hold',
  'staging',
  'scrap',
] as const;
export type BinPurpose = (typeof BIN_PURPOSES)[number];
/**
 * Terms & conditions an org prints on the documents it issues (`org_terms`, note 59).
 *
 * `purchase` is printed on the PO this org RAISES, `sales` on the PI it ISSUES. An org that both
 * buys and sells keeps one of each — which is why terms are not a field on a billing profile.
 * Derived from the portal at the boundary, never sent by the client.
 */
export const ORG_TERMS_KINDS = ['purchase', 'sales'] as const;
export type OrgTermsKind = (typeof ORG_TERMS_KINDS)[number];

/** Retirement, not deletion — a set an agreement froze against must stay readable. */
export const ORG_TERMS_STATUSES = ['active', 'disabled'] as const;
export type OrgTermsStatus = (typeof ORG_TERMS_STATUSES)[number];

/** A title is a list entry, not a paragraph. */
export const ORG_TERMS_TITLE_MAX_LENGTH = 200;
/**
 * The body, measured AFTER sanitising. Twenty thousand characters is several printed pages of
 * terms — beyond that it is an attachment, not a clause list.
 */
export const ORG_TERMS_CONTENT_MAX_LENGTH = 20_000;

// --- Notifications (docs/42) ------------

// What became of one queued notification email. `sent` means SES ACCEPTED it, not that it
// reached the inbox — delivery/bounce would need SES events, which we don't consume yet.
export const EMAIL_DELIVERY_STATUSES = ['queued', 'sent', 'failed'] as const;
export type EmailDeliveryStatus = (typeof EMAIL_DELIVERY_STATUSES)[number];

// How a notification should look in the inbox — the client picks the icon and colour from it.
// Set per event type by its rule; `info` when the rule says nothing.
export const NOTIFICATION_TYPES = ['success', 'warning', 'info'] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];
