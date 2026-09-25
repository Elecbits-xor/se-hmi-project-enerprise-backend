import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { grnStatus } from './enums.js';
import { memberships, organizations } from './identity.js';
import { globalPackagings } from './packaging.js';
import { inwardLines, inwards } from './inward.js';
import { DEFAULT_GRN_STATUS } from '../../shared/constants/constants.js';

/**
 * GRN — the goods receiving note (docs/30), the document that turns "a truck arrived" into "this
 * material, in these packages, is now in our custody".
 *
 * WHERE IT SITS. `inwards` counts what came through the gate; this says what the material actually
 * IS once somebody opened the cartons and read the labels — which lot each package belongs to, and
 * how much of it survived inspection. Both require a person to have handled the goods, which is why
 * neither is on the receipt.
 *
 * IT HOLDS NO COPIES. The part, its MPN, manufacturer, description, unit and material kind are all
 * read through the NOT NULL `inward_line_id` rather than duplicated, so they cannot drift from what
 * the gate recorded. The test for whether a column belongs here is grain, not subject: a fact with
 * one value per counted line is read upstream, while a fact that differs between two reels of the
 * same line has nowhere else to live.
 *
 * NOR DOES IT HOLD THE SHELF RECORD. There is no `inventory_item_id`, because resolving a package to
 * one is a LOOKUP and not a judgement: `uq_inventory_items_org_mpn` makes `(org_id, normalize(mpn))`
 * the single upsert target, and `internal_part_number` is server-allocated precisely so an arriving
 * part nobody has listed still gets a row instead of failing the delivery. Storing the answer here
 * would cache a deterministic join. When posting-to-stock lands it needs a row of its own anyway —
 * one that names the package, the shelf record and the quantity moved — and that row, not this one,
 * is where the resolution belongs, since it is also the only honest record of WHEN stock moved.
 *
 * ONE ROW PER PHYSICAL PACKAGE, which is the central decision and the reason this table exists
 * separately from `inward_lines` at all. A dispatched line of 10,000 resistors arrives as three
 * reels; the goods receiving LABEL is printed one per reel and stuck on it, and from that moment
 * the reel is the thing that has a location, a lot and a fate. So one inward line legitimately
 * becomes several rows here, and `SUM(received_qty) GROUP BY inward_line_id` is what reconciles
 * back to what the gate counted.
 *
 * The lot is a COLUMN, not a parent row. A lot arriving as three reels repeats across three rows,
 * which is a real cost — nothing in the database stops the copies drifting, and the service must
 * write them from one input. It is accepted because the alternative (a lot header with a packages
 * child) puts every interesting field on the child anyway: location, physical condition and the
 * label's identity are all facts about ONE package, and grouping by lot for a recall needs an
 * index, not a table.
 *
 * WHAT IS STILL NOT HERE: the AQL verdict. `accepted_qty`/`rejected_qty` below record the OUTCOME
 * per package, but the sampling plan, sample size, accept/reject numbers and the inspector belong
 * to the IQC tables, keyed per inspection lot — because a lot is what ANSI/ASQ Z1.4 samples, while
 * a water-stained reel is rejected on its own without any sampling at all. Both rejections are
 * real and they happen at different levels; this table holds the per-package one.
 *
 * ALSO NOT HERE, AND OWED: where the package physically sits. `storage_location`, `expiry_date` and
 * `packaging` were all cut for the same reason as `date_code` — nothing reads them until the label
 * printer, posting-to-stock and the incoming checks exist. The location is the one with a debt
 * attached, because unlike a date code stamped on a reel it is a fact the org ASSIGNS: if no column
 * holds it, it exists nowhere but on a printed sticker. It has to land before posting-to-stock
 * ships, since "material in an IQC location is NOT stock" is the invariant that keeps uninspected
 * goods out of what the vendor face can quote, and that invariant needs a column to read. Whether it
 * lands here or on the IQC row is the IQC table's decision to make.
 */
export const grnNumberSequences = pgTable('grn_number_sequences', {
  orgId: uuid('org_id')
    .primaryKey()
    .references(() => organizations.id, { onDelete: 'cascade' }),
  nextValue: bigint('next_value', { mode: 'number' }).notNull().default(0),
  prefix: text('prefix').notNull().default('GRN-'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * grns — the document header. One per inspection sitting, NOT one per carton and not necessarily
 * one per receipt: a delivery opened over two days issues two GRNs against the same `inward_id`,
 * which is why there is no unique on that column. A carton never gets its own document, because a
 * carton is packing and routinely holds several parts.
 */
export const grns = pgTable(
  'grns',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // The RECEIVER, always — the same direction rule as `inwards`, so no portal_type column.
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),

    /**
     * The receipt being inspected. NOT NULL and RESTRICT, unlike `inwards.shipment_id` which is
     * nullable: a GRN with no receipt behind it would be material that entered the building
     * without being counted, which is the one thing the gate exists to prevent. The manual receipt
     * already covers "no dispatch record" one level up, so this table needs no escape hatch.
     */
    inwardId: uuid('inward_id')
      .notNull()
      .references(() => inwards.id, { onDelete: 'restrict' }),

    /**
     * The number written on every label this document prints — GRN-000042.
     *
     * Server-allocated from the org's own counter in the insert transaction, same as
     * `inwards.inward_number` and for the same reason: it is per-ORG because a GRN is issued by
     * whoever RECEIVES, so two tenants both having a GRN-000042 is correct. `grn_number_key`
     * carries the uniqueness as normalize(trim + lowercase).
     */
    grnNumber: text('grn_number').notNull(),
    grnNumberKey: text('grn_number_key').notNull(),

    status: grnStatus('status').notNull().default(DEFAULT_GRN_STATUS),

    // There is deliberately NO `received_at`. The label's "Received Date" is
    // `inwards.arrived_at`, one join away through `inward_id`: a GRN covers exactly one receipt and
    // therefore exactly one arrival, so a copy here would add nothing and could disagree with its
    // source the first time somebody corrects the gate's entry.
    remarks: text('remarks'),
    // Why the document was voided. Free text, matching `inwards.cancellation_reason`: the reasons
    // are operational rather than a set the code branches on.
    cancellationReason: text('cancellation_reason'),

    /**
     * Who cut it. Nullable ONLY because the membership FK sets null on delete — a GRN is always the
     * work of a person, unlike an `inwards` row which the dispatch trigger can create with no
     * author. So NULL here means "the receiver has since been removed", never "the system did it",
     * and the two cannot be confused because this table has no system-created path.
     */
    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // The receipt must belong to the same org as the document. Without this the `org_id` above is
    // an assertion, and every `(id, org_id)` pair a line points at inherits the weakness.
    foreignKey({
      columns: [t.inwardId, t.orgId],
      foreignColumns: [inwards.id, inwards.orgId],
      name: 'grns_inward_org_fk',
    }).onDelete('restrict'),

    unique('uq_grns_org_number').on(t.orgId, t.grnNumberKey),
    // Redundant as keys — `id` is unique alone — and that is the point: they are what `grn_lines`
    // points its composite FKs at, so a line cannot claim an org or a receipt this document does
    // not have. Same trick as `uq_inwards_id_org`.
    unique('uq_grns_id_org').on(t.id, t.orgId),
    unique('uq_grns_id_inward').on(t.id, t.inwardId),

    index('idx_grns_org_status').on(t.orgId, t.status),
    // "Every GRN cut against this receipt" — the reconciliation read, and the reason `inward_id`
    // is deliberately not unique.
    index('idx_grns_inward').on(t.inwardId),

    // A cancelled document explains itself; a live one has nothing to explain. Mirrors
    // `inwards_cancellation_reason_requires_cancelled`.
    check(
      'grns_cancellation_reason_requires_cancelled',
      sql`${t.cancellationReason} IS NULL OR ${t.status} = 'cancelled'`,
    ),
  ],
);

/**
 * grn_lines — one row per PHYSICAL PACKAGE received: this reel, this bag, this stack of panels.
 * One goods receiving label is printed per row, so the row and the sticker are 1:1 and there is
 * never a question about which of three reels a given label belongs to.
 */
export const grnLines = pgTable(
  'grn_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // CASCADE: a line has no meaning apart from its document, so it is part of that row rather
    // than a reference to it. The same and only cascade `inward_lines` allows itself.
    grnId: uuid('grn_id')
      .notNull()
      .references(() => grns.id, { onDelete: 'cascade' }),
    // Carried so a line can be scoped without joining the header, and so IQC rows below have an
    // `(id, org_id)` pair to point their own copies at. FK-checked, so it is proven not asserted.
    orgId: uuid('org_id').notNull(),

    /**
     * The receipt and the counted line this package came out of. Both copied, because the composite
     * FKs below need the pair to prove the inward line belongs to THIS document's receipt rather
     * than to any receipt in the database.
     *
     * `inward_line_id` is NOT NULL, and that is what lets this table hold no identity of its own:
     * the part, its MPN, manufacturer, description and unit are all read through here rather than
     * copied, so they cannot drift from what the gate recorded. A package found at inspection that
     * nobody counted at the gate is handled by ADDING an inward line at `MAX(line_no) + 1` — which
     * is already how gate additions work — not by allowing an orphan label.
     */
    inwardId: uuid('inward_id').notNull(),
    inwardLineId: uuid('inward_line_id').notNull(),

    // The label's line number within the document — 1, 2, 3. Service-assigned in the same
    // transaction, backstopped by the unique below, exactly as `inward_lines.line_no` is.
    lineNo: integer('line_no').notNull(),

    /**
     * The lot, read off THIS package's label. Deferred out of `inward_lines` to here because this is
     * where it is acted on: the lot is what a recall is scoped by and what IQC samples.
     *
     * Unvalidated text, as on `shipment_items.lot_number` — a supplier's lot format is the
     * supplier's business, and a CHECK would block receiving over a label nobody can change.
     *
     * The label's other traceability fields are NOT here yet, on purpose. `date_code` and
     * `country_of_origin` are real per-package facts, but nothing reads them until incoming checks
     * (age, counterfeit) and import documentation exist, and the label they print on is not built.
     * They come back as one ALTER when a consumer does.
     *
     * The supplier-vs-manufacturer split anticipated here HAS now arrived, as
     * `manufacturer_lot_number` below. This column keeps its general name and its meaning: the lot
     * the package was received under, which on a distributor's reel is the distributor's own.
     */
    lotNumber: text('lot_number'),

    /**
     * The lot the PART's maker assigned, where the package carries both.
     *
     * A distributor re-reels and re-labels, so the number on the outside is theirs and traces only
     * as far back as them. A recall issued by the manufacturer names this one, which is why it is
     * a second column rather than a replacement: losing either breaks a different half of the
     * chain, and a single field would silently record whichever the receiving clerk happened to
     * read first.
     *
     * Optional, and usually absent — most reels show one number, and a clerk who cannot tell the
     * two apart should leave this empty rather than guess.
     */
    manufacturerLotCode: text('manufacturer_lot_number'),

    /**
     * The physical form this package arrived in — a row in `globalPackagings`, not a pgEnum value.
     * Optional: 40 of the rows that exist today have none, and a missing form must not block a
     * receipt.
     *
     * WAS `component_packaging`. The platform already maintains `globalPackagings` as the one list of
     * physical forms — `containers.container_type_id` reads it too — and keeping a parallel enum
     * meant two overlapping lists, one of which needed a migration to extend.
     */
    packagingId: uuid('packaging_id').references(() => globalPackagings.id, {
      onDelete: 'restrict',
    }),

    /**
     * The date code printed on the label — '2418' for week 18 of 2024.
     *
     * Captured HERE because this is the moment somebody has the carton open and the label in
     * their hand; by put-away the box may be closed and back on a pallet. It is what
     * `stock_lots.manufactured_at` is derived from for a part whose label carries no explicit
     * manufacturing date, which is most of them.
     *
     * Unvalidated text, like the two lot numbers beside it: date-code formats are the
     * manufacturer's business and vary by maker, so a CHECK would block receiving over a label
     * nobody can change.
     */
    dateCode: text('date_code'),

    /**
     * The receiving clerk's three checks against the package in front of them: that the maker is
     * the one ordered, that the goods are physically sound, and that the lot markings are present
     * and legible.
     *
     * NOT the IQC verdict. These are recorded at the bench by whoever opened the carton, before
     * any inspection task exists, and they are what `accepted_qty`/`rejected_qty` are reasoned
     * from — a rejection with none of these ticked is a clerk who condemned a reel without saying
     * what was wrong with it.
     *
     * `false` by default rather than nullable, deliberately: an unticked box means "not checked",
     * which for a quality record is the same claim as "not verified". A third state would only
     * invite a screen to render two kinds of blank.
     *
     * Three columns rather than a flags array because each is asked of a different thing and they
     * gain their own consequences separately — a failed physical check already routes differently
     * from a wrong manufacturer, and an array would make that a string comparison.
     */
    manufacturerVerified: boolean('manufacturer_verified').notNull().default(false),
    physicalConditionVerified: boolean('physical_condition_verified')
      .notNull()
      .default(false),
    lotInformationVerified: boolean('lot_information_verified').notNull().default(false),

    /**
     * Shelf life applicability, duration, unit, and physical manufacturing / expiry dates.
     */
    shelfLifeApplicable: boolean('shelf_life_applicable').notNull().default(false),
    shelfLifeDuration: integer('shelf_life_duration'),
    shelfLifeUnit: text('shelf_life_unit'),
    manufacturingDate: timestamp('manufacturing_date', { withTimezone: true }),
    expiryDate: timestamp('expiry_date', { withTimezone: true }),

    /**
     * This package's quantity, and what became of it.
     *
     * `received_qty` is NOT NULL and positive: unlike a receipt line, which can record an
     * expectation that never arrived, a GRN line exists because a physical package is in somebody's
     * hands. A package of nothing is not a package.
     *
     * `accepted_qty`/`rejected_qty` are NULL until inspected — NULL means "not yet judged", which
     * is different from a judged zero, and the CHECK below keeps their sum inside what arrived.
     * They are the OUTCOME only; the sampling plan and the inspector live in the IQC tables.
     */
    receivedQty: integer('received_qty').notNull(),
    acceptedQty: integer('accepted_qty'),
    rejectedQty: integer('rejected_qty'),

    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // The line's org must be the document's org...
    foreignKey({
      columns: [t.grnId, t.orgId],
      foreignColumns: [grns.id, grns.orgId],
      name: 'grn_lines_grn_org_fk',
    }).onDelete('cascade'),
    // ...and the line's receipt must be the document's receipt...
    foreignKey({
      columns: [t.grnId, t.inwardId],
      foreignColumns: [grns.id, grns.inwardId],
      name: 'grn_lines_grn_inward_fk',
    }).onDelete('cascade'),
    // ...which is what makes this one mean something: the counted line belongs to that same
    // receipt. Without the pair above it would only prove the line belongs to SOME receipt.
    foreignKey({
      columns: [t.inwardLineId, t.inwardId],
      foreignColumns: [inwardLines.id, inwardLines.inwardId],
      name: 'grn_lines_inward_line_fk',
    }).onDelete('restrict'),

    // Line numbers are unique within a document and that is the only uniqueness: the same part and
    // the same lot can both repeat across packages, which is the entire point of this table.
    unique('uq_grn_lines_grn_line_no').on(t.grnId, t.lineNo),
    // Targets for the IQC rows that will point back at a package, so their own copies stay
    // unfalsifiable.
    unique('uq_grn_lines_id_org').on(t.id, t.orgId),
    unique('uq_grn_lines_id_grn').on(t.id, t.grnId),

    // "How much of this counted line was actually labelled" — the reconciliation join back to the
    // gate's count, and the query the per-package split exists to make answerable.
    index('idx_grn_lines_inward_line').on(t.inwardLineId),
    /**
     * THE RECALL QUERY: "which packages held lot X". This is what makes lot traceability a feature
     * rather than a column nobody can search, and it is why the lot may repeat across rows without
     * a parent table.
     */
    index('idx_grn_lines_org_lot').on(t.orgId, t.lotNumber),
    // The same recall query from the other end: a manufacturer's recall names THEIR lot, which is
    // not the number on a distributor's label and so cannot be answered by the index above.
    index('idx_grn_lines_org_mfr_lot').on(t.orgId, t.manufacturerLotCode),

    check('grn_lines_line_no_positive', sql`${t.lineNo} > 0`),
    // A package holds something. See the column comment: a GRN line exists because material is in
    // somebody's hands, so zero is not a short delivery here the way it is on a receipt line.
    check('grn_lines_received_qty_positive', sql`${t.receivedQty} > 0`),
    check(
      'grn_lines_accepted_qty_non_negative',
      sql`${t.acceptedQty} IS NULL OR ${t.acceptedQty} >= 0`,
    ),
    check(
      'grn_lines_rejected_qty_non_negative',
      sql`${t.rejectedQty} IS NULL OR ${t.rejectedQty} >= 0`,
    ),
    /**
     * The verdict cannot exceed what arrived. COALESCE on both sides on purpose: a partly judged
     * package (accepted set, rejected still NULL) must be legal, because an inspector records an
     * acceptance before deciding what to do with the remainder. Without the coalesce the whole
     * comparison would go NULL and the constraint would silently pass.
     */
    check(
      'grn_lines_verdict_within_received',
      sql`COALESCE(${t.acceptedQty}, 0) + COALESCE(${t.rejectedQty}, 0) <= ${t.receivedQty}`,
    ),
    // No `has_identity` CHECK here, unlike `inward_lines`: identity is not this table's to assert.
    // `inward_line_id` is NOT NULL and its FK is enforced, so every package already inherits a
    // counted line that passed `inward_lines_has_identity`. Repeating the rule would only let the
    // two drift.
  ],
);

export type GrnRow = typeof grns.$inferSelect;
export type GrnLineRow = typeof grnLines.$inferSelect;
