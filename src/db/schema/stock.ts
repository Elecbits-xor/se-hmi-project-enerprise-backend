import { sql } from 'drizzle-orm';
import {
  bigint,
  char,
  check,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  lotKind,
  lotStatus,
  qualityState,
  stockReservationAction,
  stockReservationStatus,
  stockSourceKind,
  stockTransactionKind,
  rohsStatus,
} from './enums.js';
import { warehouses } from './facilities.js';
import { grnLines } from './grn.js';
import { memberships, organizations } from './identity.js';
import { materials } from './inventory.js';
import { iqcTasks } from './iqc.js';
import { projects } from './projects.js';
import { bins } from './storage.js';
import { globalUoms } from './uom.js';

/**
 * The stock model: what we physically hold, where, and every movement that got it there.
 *
 * WHAT IT REPLACES. `inventory_item_packagings.stock` was the entire quantity model — one
 * unitless integer per (part, packaging form). Under `unique (inventory_item_id, packaging)`
 * one part could never be held in two bins, two lots or two quality states at once, because
 * there was exactly one row available to hold the number. No service code recovers a dimension
 * the key has collapsed.
 *
 * Everything the receiving chain already knew — MPN, manufacturer, MSL, RoHS, supplier lot,
 * manufacturer lot, manufacturing and expiry dates, all captured on `inward_lines` and
 * `grn_lines` — stopped at the quality decision, because `stock + passedQty` has nowhere to put
 * any of it. That is why you could ask "which packages did lot X arrive in" but not "do I still
 * have any of lot X on the shelf", which is the question a recall actually asks.
 *
 * FOUR TABLES, THREE JOBS:
 *
 *   stock_lots          the physical batch — the label's facts, frozen at receipt
 *   stock_transactions  one row per ACTION (the posted document)
 *   stock_movements     its signed legs — the append-only ledger, and the TRUTH
 *   stock_positions     the balance, a projection of the ledger maintained in the same
 *                       transaction so the two cannot disagree
 *
 * ONE POSTING PATH. A single service function is the only code in this repository permitted to
 * change a quantity. Put-away, issue, GRN cancel and the IQC release are all the same write
 * with a different reason on the transaction. That is what makes `stock + passedQty` deletable
 * rather than merely refactored.
 *
 * STOCK BEGINS AT THE GRN, not at the IQC release. A receipt posts into a receiving bin at
 * `quarantine`, and the release is a MOVE to `available`. Material is therefore visible from
 * the moment it arrives rather than sitting physically in the building as nothing for days, and
 * `grn_lines.received_qty` is the single number that posts — where `iqc_tasks.passed_qty` and
 * `grn_lines.accepted_qty` are two numbers that can drift apart.
 *
 * INTEGER QUANTITIES IN THE ITEM'S BASE UNIT, everywhere. Wire is stocked in mm, paste in
 * grams — the same discipline money uses with minor units. A conversion that does not land on a
 * whole base quantity is REFUSED, never rounded, because a fractional tail that fails a check
 * three tables later is unexplainable.
 *
 * THERE IS NO COLUMN NAMED `available`. `quantity_base` is ON HAND: physical, including held,
 * rejected and expired material. What may actually be issued is a derived expression that
 * lives in exactly one repository function, so a list view and a posting check cannot compute
 * it differently.
 */

/**
 * stock_lots — one physical batch of one item: everything that arrived together and shares a
 * history. Same vendor, same manufacturing date, same GRN, same expiry.
 *
 * A LOT IS NOT A GRN LINE, and this is the grain that matters. `grn_lines` carries the lot as a
 * repeated COLUMN — its own comment says "a lot arriving as three reels repeats across three
 * rows" — which is correct for receiving, where the package is the unit of work. For stock the
 * LOT is the unit of work: one panel batch split across two cartons is two `grn_lines` and ONE
 * row here. Keyed the other way, FEFO would see two rows with identical expiry and "have I any
 * of this batch left" would be a GROUP BY.
 *
 * WHAT IS COPIED, WHAT IS JOINED, WHAT IS NEVER DUPLICATED:
 *   copied  the label's own facts — both lot codes, date code, manufacturing and expiry dates,
 *           country of origin, RoHS as declared, the supplier. These are FROZEN facts about a
 *           physical batch; a label does not change. The same pattern as
 *           `invoices.billing_snapshot` and `quotes.price_breaks` ("frozen").
 *   joined  the bench checks, the received quantities, the IQC verdict, the invoice — all
 *           reached through `grn_line_id`.
 *   never   mpn, manufacturer, description. Those are live and editable, and are reached
 *           through `item_id`. A copy of an editable fact is a second source of truth.
 */
export const lots = pgTable(
  'lots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    materialId: uuid('material_id').notNull(),

    // Our own handle for this batch, unique per item. Distinct from the two supplier-authored
    // codes below because a lot may exist without either — an opening balance, a production
    // output, a pile somebody found in a drawer.
    lotCode: text('lot_code').notNull(),
    /**
     * The normalised copy (trim + lower) that CARRIES the uniqueness, so `ABC-1` and `abc-1 `
     * cannot both be registered as separate batches of one material. Stored rather than computed
     * so the unique constraint stays a plain index.
     */
    lotCodeKey: text('lot_code_key').notNull(),
    /**
     * When the batch physically landed. Distinct from `created_at`, which is when the ROW was
     * written: an opening balance is keyed in months after the goods arrived, and ageing has to be
     * measured from the shelf rather than from the migration.
     */
    receivedDate: timestamp('received_date', { withTimezone: true }),

    // The lot the SUPPLIER's label declares, from grn_lines.lot_number. Unvalidated text: a
    // supplier's lot format is the supplier's business, and a CHECK here would block receiving
    // over a label nobody can change.
    supplierLotCode: text('supplier_lot_code'),
    // The lot the PART's maker assigned, from grn_lines.manufacturer_lot_number. This is the one
    // a manufacturer's recall names, which is why it carries its own index below.
    manufacturerLotCode: text('manufacturer_lot_code'),
    // The date code printed on the label — '2418' for week 18 of 2024. Kept raw beside the
    // parsed date, for the same reason components.msl_raw is kept beside msl_level_id: a
    // parser that reads a format wrong can be re-run over what we already hold.
    dateCode: text('date_code'),

    manufacturingDate: timestamp('manufacturing_date', { withTimezone: true }),
    /**
     * NULL means this batch does not expire, and that is a real answer — a resistor does not.
     * Computed from the item's shelf-life policy at receipt rather than re-keyed at the bench,
     * so one item cannot have two different shelf lives depending on who typed the GRN.
     *
     * FEFO is `ORDER BY expires_at`, and the expiry sweep is a range read on it. A lot with a
     * NULL expiry simply never appears in either — which is why the item's
     * `shelf_life_applicable`/`shelf_life_days` pair is CHECK-constrained to be both-or-neither.
     */
    expiryDate: timestamp('expiry_date', { withTimezone: true }),

    // WHO supplied this batch. On the LOT and not on the item, because one row per MPN per org
    // means the same resistor from Mouser and from a local distributor is ONE item — a supplier
    // column up there would fork the part and split its stock total. Nullable pair, same idiom
    // as `inwards`: an org id when the supplier is on the platform, a name when it is not.
    supplierOrgId: uuid('supplier_org_id').references(() => organizations.id, {
      onDelete: 'restrict',
    }),
    supplierName: text('supplier_name'),
    // ISO 3166-1 alpha-2. The same MPN made in China and in the Philippines are two batches
    // with two origins, and it is the origin that drives customs duty — so it belongs to the
    // batch and could never be a column on the item.
    countryOfOrigin: char('country_of_origin', { length: 2 }),
    /**
     * RoHS AS DECLARED FOR THIS BATCH, which is a different question from the item's.
     * `inventory_items.rohs_status` is what the part is SPECIFIED as, read at design time.
     * This is what the supplier certified for the goods in front of you, read at audit time —
     * and an auditor asks for the certificate, not the datasheet.
     */
    rohsStatus: rohsStatus('rohs_status').notNull().default('unknown'),

    /**
     * WHO OWNS THIS BATCH — `purchase` is ours, `free_issue` is the customer's material held
     * for their project.
     *
     * ON THE LOT AND NOT ON THE POSITION, which is the whole reason this is cheap: `lot_id` is
     * already part of `uq_stock_positions_grain`, so ownership recorded here separates customer
     * material from our own automatically — even in the same bin — without adding a column to
     * the grain and recomputing every balance on live stock.
     *
     * A bare flag would not be enough. "Not ours" cannot stop the thing it exists to stop —
     * issuing customer A's material to customer B's project — so the owner and the project it
     * arrived for are part of the fact, not decoration on it.
     */
    kind: lotKind('kind').notNull().default('purchase'),
    /**
     * The org that still owns the material. RESTRICT for the same reason `supplier_org_id` is:
     * this column is what attributes ownership, so deleting an org must not silently turn
     * somebody else's stock into ours.
     */
    ownerOrgId: uuid('owner_org_id').references(() => organizations.id, {
      onDelete: 'restrict',
    }),
    /**
     * The project the material was sent for. A PLAIN FK, not the composite `(id, org_id)` pair
     * used elsewhere in this file, and deliberately: on a free issue the project belongs to the
     * CUSTOMER while this lot sits in OUR org, so a composite FK would assert a tenancy link
     * that does not hold. `inwards.project_id` is a plain FK for the same reason.
     */
    ownerProjectId: uuid('owner_project_id').references(() => projects.id, {
      onDelete: 'restrict',
    }),

    /**
     * The package this batch was received on — the audit trail to the GRN, the inward, the PO,
     * the vendor and the invoice, none of which are duplicated here.
     *
     * NULLABLE, and deliberately: stock does not only arrive through a GRN. An opening balance
     * at go-live, a production output, consigned material and a cycle-count discovery all have
     * none. If a lot could only exist via a GRN you could not load your existing shelves on the
     * day you switch this on.
     *
     * A NULL here is NEVER read as "somebody typed this in" — the source is declared on the
     * transaction (`source_kind = 'manual'`), because a null cannot distinguish an opening
     * balance from a bug.
     */
    sourceGrnLineId: uuid('source_grn_line_id').references(() => grnLines.id, {
      onDelete: 'restrict',
    }),
    // The inspection that judged this batch, where one did.
    iqcTaskId: uuid('iqc_task_id').references(() => iqcTasks.id, {
      onDelete: 'restrict',
    }),

    // A statement about the BATCH, not about any one pile of it: `expired` when its shelf life
    // runs out wherever it sits, `blocked` when the vendor recalls it. The quality of a
    // particular pile is `stock_positions.quality_state`, which is a different axis.
    status: lotStatus('status').notNull().default('active'),

    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.materialId, t.orgId],
      foreignColumns: [materials.id, materials.orgId],
      name: 'lots_material_fk',
    }),
    // On the NORMALISED key, not the raw code, so case and padding cannot register the same
    // batch twice.
    unique('uq_lots_material_code').on(t.orgId, t.materialId, t.lotCodeKey),
    // The composite-FK target for positions and movements.
    unique('uq_lots_id_org').on(t.id, t.orgId),
    /**
     * THE RECALL QUERY, and the reason this table exists. A manufacturer's recall names THEIR
     * lot, and this answers it against stock ON HAND rather than against receipt history —
     * "where is it now", not "when did it arrive".
     */
    index('idx_lots_org_mfr_code').on(t.orgId, t.manufacturerLotCode),
    index('idx_lots_org_supplier_code').on(t.orgId, t.supplierLotCode),
    // FEFO picking, and the "what expires in the next 30 days" sweep. Partial because most
    // lots never expire and would otherwise bloat an index nothing reads them through.
    index('idx_lots_org_expiry')
      .on(t.orgId, t.expiryDate)
      .where(sql`${t.expiryDate} IS NOT NULL`),
    index('idx_lots_org_material').on(t.orgId, t.materialId),
    index('idx_lots_source_grn_line').on(t.sourceGrnLineId),
    // A supplier is identified one way or the other. Both NULL is legitimate (an opening
    // balance nobody can attribute); both set is a row that disagrees with itself.
    check(
      'lots_supplier_chk',
      sql`NOT (${t.supplierOrgId} IS NOT NULL AND ${t.supplierName} IS NOT NULL)`,
    ),
    // A shelf life that ends before it begins is a typo, and one that reaches stock silently
    // makes FEFO issue the wrong batch first.
    /**
     * Free issue always names its owner and the project it came for. This MIRRORS
     * `inwards_free_issue_has_project` on purpose: the lot must not be able to record a looser
     * version of the fact than the receipt that created it.
     *
     * Stated the permissive way round so a `purchase` row is unconstrained — ownership columns
     * on our own stock are meaningless, not merely optional.
     */
    check(
      'lots_free_issue_has_owner_chk',
      sql`${t.kind} <> 'free_issue' OR (${t.ownerOrgId} IS NOT NULL AND ${t.ownerProjectId} IS NOT NULL)`,
    ),
    /**
     * "What customer material are we holding, and for whose project" — the free-issue register,
     * and the read that a reconciliation at project close is built on. Partial, because almost
     * every lot is a purchase and those rows would otherwise dominate an index nothing reads
     * them through.
     */
    index('idx_lots_owner')
      .on(t.orgId, t.ownerOrgId, t.ownerProjectId)
      .where(sql`${t.kind} = 'free_issue'`),
    check(
      'lots_expiry_after_manufacture_chk',
      sql`${t.expiryDate} IS NULL OR ${t.manufacturingDate} IS NULL OR ${t.expiryDate} > ${t.manufacturingDate}`,
    ),
  ],
);

/**
 * stock_transactions — ONE ROW PER ACTION. The posted document; its legs are `stock_movements`.
 *
 * This is the "group": a movement names its transaction, and two movements carrying the same
 * `transaction_id` happened together as one posting.
 *
 * WHY A TABLE AND NOT A `group_id` COLUMN ON THE LEG. Every column here is a fact about the
 * ACTION rather than about a leg — the reason, the source document, the note, who did it. On a
 * two-leg move, carrying them on the legs stored all of them twice, against six genuinely
 * per-leg columns. And `idempotency_key` describes the POSTING: declared unique, only one leg
 * of a pair could carry it and the other had to be NULL, an arbitrary choice that also made it
 * impossible to tell from a leg whether its posting was guarded at all.
 *
 * THE GROUPING CANNOT BE DERIVED. One transaction has one source, but one source may have
 * SEVERAL transactions: an IQC task produces an `iqc_release` AND an `iqc_reject`, two rows
 * here sharing one `source_id`. Grouping by source would merge two separate decisions, and
 * grouping by timestamp fails because two postings can land in the same millisecond.
 *
 * REVERSAL reads a transaction, inserts a NEW one, and negates the original's legs. Nothing
 * here is ever updated or deleted — which is also how this table discharges CLAUDE.md §13's
 * audit obligation for quantity: there is no general `audit_log` in this repository, and for
 * stock the ledger IS the audited record, written in the same transaction as the change.
 */
export const stockTransactions = pgTable(
  'stock_transactions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),

    /**
     * The human handle — `STX-EL-000001`, per org. The letters are the org's short code.
     * What a person quotes in a dispute; a uuid is not something anyone reads aloud.
     * Nullable because every transaction posted before numbering has none, and backfilling
     * invented numbers would be worse than an honest null.
     */
    transactionNo: text('transaction_no'),
    kind: stockTransactionKind('kind').notNull(),

    /**
     * WHICH document caused this, as a kind + id pair rather than one nullable FK per cause: a
     * transaction has exactly one cause, and a column cannot reference five tables.
     *
     * The cost is no referential integrity, and it is acceptable here for one specific reason —
     * none of those documents is ever deleted. A GRN is CANCELLED, never removed, precisely "so
     * the number is never reused". If any of them were deletable this would be a dangling
     * pointer and would need to be modelled differently.
     *
     * `manual` is what keeps an unsourced posting honest: an opening balance has no document,
     * and the absence is DECLARED here rather than inferred from a null somewhere else.
     */
    sourceType: stockSourceKind('source_type'),
    sourceId: uuid('source_id'),
    /**
     * Set on issues to a project, so project consumption is a query on THIS table rather than a
     * join out through whichever source document happened to cause it.
     */
    projectId: uuid('project_id'),
    /**
     * The transaction this one undoes. A correction is a NEW transaction whose legs are the
     * original's negated — never an edit, because deleting a wrong entry also deletes the evidence
     * that a mistake was made, and an auditor cannot verify what they cannot see.
     *
     * The unique below is the real protection: reverse the same receipt twice and you have
     * invented stock out of an apology.
     */
    reversesTransactionId: uuid('reverses_transaction_id'),

    /**
     * What makes a retried release or a double-clicked approval post exactly once.
     *
     * It closes a live hole: `approveTask` checks `task.status === 'approved'` in application
     * code and then calls the release, whose task UPDATE carries no status predicate — so two
     * concurrent approvals both pass the check and both post. A unique key on the intent means
     * the second insert fails instead of doubling the stock.
     *
     * Nullable, because a genuinely repeatable action (a manual adjustment somebody means to do
     * twice) has no natural key. Unique per org where present.
     */
    /**
     * WHY, in words, where the kind alone does not say it. Required for an adjustment, a cycle
     * count and a reversal — enforced by the CHECK below rather than only in the service, because
     * an unexplained correction is precisely the row an audit stops on, and a rule the database
     * does not hold is one a future code path will forget.
     *
     * Distinct from `note`: the note is optional colour on any posting, this is the justification
     * for a number nobody counted having moved.
     */
    reason: text('reason'),
    idempotencyKey: text('idempotency_key'),

    // A person's reason in their own words. MANDATORY for every adjustment reason, enforced in
    // the service: an adjustment is the one posting with no vendor, no invoice and no
    // inspection behind it, so the note is the only evidence it will ever have.
    note: text('note'),

    // NULL means the system posted it with no human author — the same idiom
    // `bom_quote_offers` uses to tell a vendor-typed offer from an API-sourced one. `set null`
    // so a departed member does not take the ledger's history with them.
    postedByMembershipId: uuid('posted_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    postedAt: timestamp('posted_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // The composite-FK target for the legs.
    unique('uq_stock_transactions_id_org').on(t.id, t.orgId),
    /**
     * A correction has to say why. The three adjustment kinds move a balance against no document,
     * and a reversal undoes one already posted: in every case the number changed because a person
     * decided it should, and that decision is the only record of it.
     */
    check(
      'stock_transactions_reason_required_chk',
      sql`(${t.kind} NOT IN ('adjustment_gain', 'adjustment_loss', 'cycle_count')
            AND ${t.reversesTransactionId} IS NULL)
          OR ${t.reason} IS NOT NULL`,
    ),
    /**
     * A transaction can be reversed AT MOST ONCE. Reverse the same receipt twice and you have
     * invented stock out of an apology. Postgres' default NULLS DISTINCT is what makes this work:
     * every transaction that reverses nothing holds NULL here and none of them collide.
     */
    unique('uq_stock_transactions_reverses').on(t.orgId, t.reversesTransactionId),
    // Partial, because most postings carry no key and NULLs would otherwise be the bulk of it.
    uniqueIndex('uq_stock_transactions_idempotency')
      .on(t.orgId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} IS NOT NULL`),
    // The human number is unique per org where it exists. Rows posted before numbering
    // hold NULL, and those must not collide with each other.
    uniqueIndex('uq_stock_transactions_no')
      .on(t.orgId, t.transactionNo)
      .where(sql`${t.transactionNo} IS NOT NULL`),
    // "Everything caused by this GRN line" / "what has this project consumed".
    index('idx_stock_transactions_source').on(t.orgId, t.sourceType, t.sourceId),
    index('idx_stock_transactions_org_created').on(t.orgId, t.postedAt),
    index('idx_stock_transactions_org_reason').on(t.orgId, t.kind),
    // A source is identified whole or not at all: a kind with no id names a table and no row,
    // and an id with no kind names a row in an unknown table.
    check(
      'stock_transactions_source_chk',
      sql`(${t.sourceType} IS NULL AND ${t.sourceId} IS NULL)
          OR (${t.sourceType} IS NOT NULL AND ${t.sourceId} IS NOT NULL)
          OR (${t.sourceType} = 'manual' AND ${t.sourceId} IS NULL)`,
    ),
  ],
);

/**
 * stock_positions — the balance. One row per distinct place-and-state a quantity can be in.
 *
 * THE GRAIN is `(item, bin, lot, quality_state)`, and every one of those four is load-bearing:
 *
 *   item + bin       a quantity names a PLACE. `bin_id` is NOT NULL — booking stock to
 *                    "somewhere in the building" is not expressible, which is why creating a
 *                    warehouse has to create its system bins in the same transaction.
 *   lot              nullable, and ONLY when the item's tracking_method is `none`.
 *   quality_state    the dimension that could not be deferred. Accepting 1,980 of 2,000 writes
 *                    TWO rows — 1,980 available and 20 rejected — never one number with a
 *                    deduction. The 20 keep a row, a bin and a quantity, so an NCR has
 *                    something to point at and a concession has something to move. Subtract
 *                    them instead and the information is gone for good.
 *
 * `UNIQUE ... NULLS NOT DISTINCT` IS LOAD-BEARING and is the single most likely way to get this
 * table subtly wrong. `lot_id` is nullable, and under Postgres' default every NULL is distinct
 * — so two rows for the same lot-less pile would BOTH insert, the balance would silently split
 * in two while every constraint still passed, and the ON CONFLICT upsert the posting path
 * depends on would have no usable target. The repo already does this deliberately:
 * `permission_groups_key_portal_org_uq` in permissions.ts uses `.nullsNotDistinct()` for the
 * same reason.
 *
 * It is also what keeps the deferred dimensions cheap. `container_id`, owner, custodian,
 * `project_id` and retention can each join this tuple later as a nullable column, because
 * all-NULL rows stay unique under these semantics and no existing pile needs splitting.
 *
 * A ROW IS NOT DELETED WHEN IT REACHES ZERO. `first_received_at` is ageing history, and
 * deleting would churn the upsert target. Reads that want pickable stock filter on quantity.
 */
export const stockPositions = pgTable(
  'stock_positions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    materialId: uuid('material_id').notNull(),
    /**
     * The FORM this pile is in — reel, tray, loose. Part of the grain, because the same count on a
     * reel and in a bag are not interchangeable: a pick-and-place loads one and not the other.
     */
    materialPackagingId: uuid('material_packaging_id'),
    binId: uuid('bin_id').notNull(),
    /**
     * Denormalized ONE level up from the bin, because "stock by warehouse" is the first query
     * every dashboard asks and it would otherwise join positions -> bins for a count. The
     * composite FK below is what keeps the copy honest rather than merely conventional — the
     * same trick `inventory_item_packagings` uses for org_id.
     *
     * Deliberately NOT `plant_id` as well: `warehouses.plant_id` is nullable (a 3PL warehouse
     * belongs to no plant of ours), so denormalizing it would push NULL-handling into every
     * stock query to save one join on a much rarer question.
     */
    warehouseId: uuid('warehouse_id').notNull(),
    /**
     * WHICH physical carrier — this reel, this tray. Part of the grain so a picker can be sent to
     * one container rather than a bin holding four, and so the half-used reel is the one finished
     * first. Nullable: loose stock on a shelf has no carrier.
     */
    containerId: uuid('container_id'),
    lotId: uuid('lot_id'),
    qualityState: qualityState('quality_state').notNull(),

    /**
     * ON HAND, as an integer in the item's base unit. Physical: it includes material that is
     * held, rejected, retained or expired. It is displayed, and it authorises nothing on its own.
     *
     * `CHECK >= 0` is the negative-stock floor `inventory_item_packagings.stock` did not have at
     * any level — not in the column, not in the service, not anywhere.
     *
     * bigint rather than numeric BECAUSE the unit is the item's smallest: 12.5 m of wire is
     * 12500 mm, 480.5 g of paste is 480500 mg if it needs that precision. A conversion that does
     * not land on a whole base quantity is refused at posting. Floats in a stock column produce
     * a fractional tail that fails a check three tables away for reasons nobody can trace.
     */
    quantity: bigint('quantity', { mode: 'number' }).notNull().default(0),

    // So ageing and slow-moving analysis do not scan the ledger. `first_received_at` survives a
    // return to zero, which is the reason a zeroed row is kept rather than deleted.
    /**
     * How much of this pile is PROMISED. A projection of the open allocations, so it is written in
     * the same transaction as the allocation and needs its own reconciliation — a stored number
     * summarising rows elsewhere can drift, and being able to check it is the only defence.
     */
    reservedQuantity: bigint('reserved_quantity', { mode: 'number' })
      .notNull()
      .default(0),
    firstReceivedAt: timestamp('first_received_at', { withTimezone: true }),
    lastMovementAt: timestamp('last_movement_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.materialId, t.orgId],
      foreignColumns: [materials.id, materials.orgId],
      name: 'stock_positions_item_fk',
    }),
    // A quantity names (bin_id, org_id) — the pairing `uq_bins_id_org` was created for, and
    // which until now had no referring foreign key at all.
    foreignKey({
      columns: [t.binId, t.orgId],
      foreignColumns: [bins.id, bins.orgId],
      name: 'stock_positions_bin_fk',
    }),
    foreignKey({
      columns: [t.warehouseId, t.orgId],
      foreignColumns: [warehouses.id, warehouses.orgId],
      name: 'stock_positions_warehouse_fk',
    }),
    foreignKey({
      columns: [t.lotId, t.orgId],
      foreignColumns: [lots.id, lots.orgId],
      name: 'stock_positions_lot_fk',
    }),
    /**
     * THE GRAIN. `NULLS NOT DISTINCT` is not a nicety — see the table header. It is also the
     * named conflict target the posting path's upsert needs, which a COALESCE-sentinel index
     * could not provide.
     */
    unique('uq_stock_positions_grain')
      .on(
        t.orgId,
        t.materialId,
        t.materialPackagingId,
        t.binId,
        t.containerId,
        t.lotId,
        t.qualityState,
      )
      .nullsNotDistinct(),
    // "How much of this item do we have, anywhere" — the roll-up behind every item page.
    index('idx_stock_positions_org_material').on(t.orgId, t.materialId),
    index('idx_stock_positions_org_warehouse_item').on(
      t.orgId,
      t.warehouseId,
      t.materialId,
    ),
    // "What is in this bin" — the cycle count and the mixed-item check on put-away.
    index('idx_stock_positions_bin').on(t.binId),
    // Recall, and FEFO's second step once the lot order is known.
    index('idx_stock_positions_org_lot').on(t.orgId, t.lotId),
    check('stock_positions_quantity_chk', sql`${t.quantity} >= 0`),
    // You cannot promise more of a pile than is in it.
    check(
      'stock_positions_reserved_chk',
      sql`${t.reservedQuantity} >= 0 AND ${t.reservedQuantity} <= ${t.quantity}`,
    ),
  ],
);

/**
 * stock_movements — the append-only ledger. The signed legs of a transaction, and the TRUTH
 * that `stock_positions` is a projection of.
 *
 * NEVER UPDATED, NEVER DELETED. A mistake is corrected by a new transaction whose legs are the
 * originals negated.
 *
 * WHY THIS EXISTS AS WELL AS THE POSITION. A position says you have 3,200. Only the ledger says
 * who took the other 800 and when. Without it a stock discrepancy is unanswerable: you adjust
 * the number, learn nothing, and it happens again next month. With it, a physical count that
 * disagrees is a question with an answer.
 *
 * IT CARRIES ONLY PER-LEG FACTS — what moved, from or to where, in what state, how much, and
 * the resulting balance. The reason, the source document, the note and the author live once on
 * the transaction.
 *
 * VERIFICATION, and the reason both tables are worth keeping:
 *
 *   SELECT p.id, p.quantity_base, SUM(m.quantity_base)
 *   FROM stock_positions p
 *   JOIN stock_movements m
 *     USING (org_id, item_id, bin_id, lot_id, quality_state)
 *   GROUP BY p.id, p.quantity_base
 *   HAVING p.quantity_base <> SUM(m.quantity_base);
 *
 * Any row that query returns is a bug. The projection can always be checked against the ledger
 * it came from, and rebuilt from it if the two ever disagree.
 */
export const stockMovements = pgTable(
  'stock_movements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),

    // THE GROUP. Two legs sharing this value happened together as one posting. `restrict`
    // rather than cascade: deleting a transaction must be impossible while its legs exist,
    // because a ledger that can lose its middle is not evidence.
    transactionId: uuid('transaction_id').notNull(),

    // The position this leg lands on — the same five columns as the position grain, which is
    // what lets the verification query above JOIN ... USING them.
    materialId: uuid('material_id').notNull(),
    /**
     * WHICH POSITION this leg landed on. Denormalised alongside the grain copies below, and the
     * join the reconciliation query drives off:
     *
     *   SUM(movements.quantity) GROUP BY position_id  ==  positions.quantity
     *
     * Without it that check has to re-derive the position from four columns, which is slower and
     * silently wrong the day the grain gains a dimension.
     */
    positionId: uuid('position_id').notNull(),
    /** The form, copied from the position's grain as it was at this instant. */
    materialPackagingId: uuid('material_packaging_id'),
    binId: uuid('bin_id').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    /** The carrier, copied from the position's grain as it was at this instant. */
    containerId: uuid('container_id'),
    lotId: uuid('lot_id'),
    qualityState: qualityState('quality_state').notNull(),

    /**
     * SIGNED: positive into a position, negative out of one.
     *
     * A move is TWO legs summing to zero — a put-away is −5000 from the receiving bin and +5000
     * into the shelf; an IQC release is −1980 from quarantine and +1980 into available at the
     * same bin. Only a genuine entry to or exit from the system is single-sided, which is why
     * the service asserts the sum per transaction rather than per row.
     *
     * Never zero: a leg that moves nothing is a bug that would otherwise sit in the ledger
     * looking like a decision.
     */
    quantity: bigint('quantity', { mode: 'number' }).notNull(),
    /**
     * The balance of THIS POSITION after this leg — not a global total. It makes the ledger
     * self-checking: replay a position's legs in order and every stored value must match.
     * Denormalized on purpose, because recomputing it means summing the whole history.
     */
    balanceAfter: bigint('balance_after', { mode: 'number' }).notNull(),
    /**
     * WHAT THE USER ACTUALLY TYPED, and the unit they typed it in — 2 against a unit of `kg` where
     * the base is grams, stored above as 2000.
     *
     * Keeping it means the screen can show them their own number back, and that a wrong conversion
     * factor can be PROVEN afterwards and recomputed. Without it the original input is
     * unrecoverable and the only record is a number nobody entered.
     */
    enteredQuantity: bigint('entered_quantity', { mode: 'number' }),
    enteredUomId: uuid('entered_uom_id').references(() => globalUoms.id, {
      onDelete: 'restrict',
    }),

    // An immutable copy of the transaction's timestamp, so a ledger read by item and date does
    // not join. Safe to copy precisely because neither row is ever updated.
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.transactionId, t.orgId],
      foreignColumns: [stockTransactions.id, stockTransactions.orgId],
      name: 'stock_movements_transaction_fk',
    }),
    foreignKey({
      columns: [t.materialId, t.orgId],
      foreignColumns: [materials.id, materials.orgId],
      name: 'stock_movements_item_fk',
    }),
    foreignKey({
      columns: [t.binId, t.orgId],
      foreignColumns: [bins.id, bins.orgId],
      name: 'stock_movements_bin_fk',
    }),
    foreignKey({
      columns: [t.warehouseId, t.orgId],
      foreignColumns: [warehouses.id, warehouses.orgId],
      name: 'stock_movements_warehouse_fk',
    }),
    foreignKey({
      columns: [t.lotId, t.orgId],
      foreignColumns: [lots.id, lots.orgId],
      name: 'stock_movements_lot_fk',
    }),
    // The legs of one posting, and the zero-sum assertion.
    index('idx_stock_movements_transaction').on(t.transactionId),
    // An item's ledger, newest first — the history view.
    index('idx_stock_movements_org_item_created').on(t.orgId, t.materialId, t.createdAt),
    // RECALL: every move of this lot and where it went, which is the question
    // `inventory_item_packagings.stock` could never answer.
    index('idx_stock_movements_org_lot').on(t.orgId, t.lotId),
    // Replay one position to verify or rebuild its balance.
    index('idx_stock_movements_position').on(
      t.orgId,
      t.materialId,
      t.binId,
      t.lotId,
      t.qualityState,
    ),
    check('stock_movements_quantity_nonzero_chk', sql`${t.quantity} <> 0`),
    check('stock_movements_balance_chk', sql`${t.balanceAfter} >= 0`),
  ],
);

/**
 * stock_reservations — a quantity of one item set aside for one project, by hand.
 *
 * SOFT, ON PURPOSE. A reservation holds "400 of this resistor for that project", not particular
 * reels: it is made while quoting and planning, before anyone picks. That is why it is its own
 * table and not `stock_positions.reserved_quantity`, which sits on one bin + lot + packaging pile
 * and so would force a choice of reel nobody has made yet. That column stays for the hard
 * reservation a pick will need, which hangs off a row here when it is built.
 *
 * ONE ACTIVE ROW PER (org, item, project). Editing changes `quantity` on that row; it never adds a
 * second one, so "what is held for this project" is a single read. A row that leaves `active`
 * stays as history and a later reservation starts a new row.
 *
 * NOT A STOCK MOVEMENT. Nothing physical moves, so it does not go through `stock_transactions`.
 * Its own trail is `stock_reservation_events`, written in the same transaction as every change.
 *
 * `org_id` is the org HOLDING the stock — a vendor reserving for a project shared with it, or an
 * org for its own project. The project usually belongs to another org, so its foreign key cannot
 * carry `org_id` the way the item's does.
 */
export const stockReservations = pgTable(
  'stock_reservations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    materialId: uuid('material_id').notNull(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    // In the item's base unit, like every other quantity in the stock tables. Zero only once the
    // row has left `active`; see the check below.
    quantity: bigint('quantity', { mode: 'number' }).notNull(),
    status: stockReservationStatus('status').notNull().default('active'),
    /**
     * The moment the hold ends: the END of the day the person picked, in India (23:59:59.999 IST).
     * People only ever choose a day; the time is the server's, so "hold until 30 Nov" means held
     * through the whole of the 30th wherever the server runs. The nightly expiry (see
     * src/cron/reservationExpiry.cron.ts) releases it once this has passed. Null holds it until
     * somebody releases it by hand.
     */
    holdUntil: timestamp('hold_until', { withTimezone: true }),
    note: text('note'),
    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    updatedByMembershipId: uuid('updated_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    releasedAt: timestamp('released_at', { withTimezone: true }),
  },
  (t) => [
    // You can only reserve your own item.
    foreignKey({
      columns: [t.materialId, t.orgId],
      foreignColumns: [materials.id, materials.orgId],
      name: 'stock_reservations_item_fk',
    }),
    // The events' composite foreign key points here, so an event cannot name another org's row.
    unique('uq_stock_reservations_id_org').on(t.id, t.orgId),
    // One live reservation per item per project: editing is an update, never a second row.
    uniqueIndex('uq_stock_reservations_active')
      .on(t.orgId, t.materialId, t.projectId)
      .where(sql`${t.status} = 'active'`),
    // "How much of this item is held, across every project" — summed on every stock read.
    index('idx_stock_reservations_active_item')
      .on(t.orgId, t.materialId)
      .where(sql`${t.status} = 'active'`),
    // "Everything held for this project" — the Stock check tab and the reservations list.
    index('idx_stock_reservations_active_project')
      .on(t.orgId, t.projectId)
      .where(sql`${t.status} = 'active'`),
    // The nightly expiry's scan: live rows with a hold date, oldest date first.
    index('idx_stock_reservations_active_hold')
      .on(t.holdUntil)
      .where(sql`${t.status} = 'active' AND ${t.holdUntil} IS NOT NULL`),
    check('stock_reservations_quantity_chk', sql`${t.quantity} >= 0`),
    check(
      'stock_reservations_active_quantity_chk',
      sql`${t.status} <> 'active' OR ${t.quantity} > 0`,
    ),
    check(
      'stock_reservations_released_at_chk',
      sql`(${t.status} = 'active') = (${t.releasedAt} IS NULL)`,
    ),
  ],
);

/**
 * stock_reservation_events — every change to a reservation, from what to what, by whom.
 *
 * NEVER UPDATED, NEVER DELETED, like `stock_movements`. The reservation row says what is held
 * now; only this says who took 100 off a project and when.
 */
export const stockReservationEvents = pgTable(
  'stock_reservation_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    reservationId: uuid('reservation_id').notNull(),
    action: stockReservationAction('action').notNull(),
    quantityBefore: bigint('quantity_before', { mode: 'number' }).notNull(),
    quantityAfter: bigint('quantity_after', { mode: 'number' }).notNull(),
    note: text('note'),
    // Null for a change the system made (`auto_released`), and once the member is removed.
    membershipId: uuid('membership_id').references(() => memberships.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.reservationId, t.orgId],
      foreignColumns: [stockReservations.id, stockReservations.orgId],
      name: 'stock_reservation_events_reservation_fk',
    }).onDelete('cascade'),
    index('idx_stock_reservation_events_reservation').on(t.reservationId, t.createdAt),
    check(
      'stock_reservation_events_quantity_chk',
      sql`${t.quantityBefore} >= 0 AND ${t.quantityAfter} >= 0`,
    ),
  ],
);

export type LotRow = typeof lots.$inferSelect;
export type StockTransactionRow = typeof stockTransactions.$inferSelect;
export type StockPositionRow = typeof stockPositions.$inferSelect;
export type StockMovementRow = typeof stockMovements.$inferSelect;
export type StockReservationRow = typeof stockReservations.$inferSelect;
export type StockReservationEventRow = typeof stockReservationEvents.$inferSelect;
