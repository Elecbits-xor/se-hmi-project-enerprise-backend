import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
// Type-only: the engine is the one definition of what a sheet holds and what it adds up to, and
// a second copy of those types here would be a second thing to keep in step with it.
import type {
  CostingResult,
  CostingSheetData,
} from '../../features/boxbuild/boxbuild.costing.engine.js';
import {
  BOX_BUILD_COSTING_STAGES,
  type BoxBuildCostingAutoCheckKey,
  type BoxBuildCostingCheckStatus,
  type BoxBuildCostingCheckVerdict,
  type BoxBuildCostingEventKind,
  type BoxBuildCostingManualCheckKey,
  type BoxBuildCostingStage,
} from '../../shared/constants/constants.js';
import { memberships, organizations } from './identity.js';
import { boxbuildProjects } from './projects.js';

/**
 * Box build COSTING — the vendor's own working behind a box build quote: one sheet per SKU, each
 * a copy of the Elecbits quote workbook (inputs, rate card, PCB calculator, costed BOM,
 * conversion stations, NRE, cost-down proposals, open items).
 *
 * This is the vendor's internal cost, so it is scoped by the VENDOR org and never read by the
 * customer. What the customer sees is written separately, at "Send to client", into the existing
 * quote offer (`boxbuild_quote_offers` + its lines + `client_terms`), which is the only path a
 * price takes across the org boundary.
 */

/** The last check run on a sheet, as stored: every automatic check's outcome, the checklist the
 *  checker ticked, and the verdict. The checker's name is a snapshot, so the record still reads
 *  correctly after the member leaves. */
export type CostingCheckRecord = {
  ranAt: string;
  ranBy: { membershipId: string; name: string | null };
  autoChecks: {
    key: BoxBuildCostingAutoCheckKey;
    label: string;
    status: BoxBuildCostingCheckStatus;
    detail: string;
  }[];
  manualChecks: {
    key: BoxBuildCostingManualCheckKey;
    label: string;
    checked: boolean;
    comment: string;
  }[];
  verdict: BoxBuildCostingCheckVerdict | null;
  note: string;
};

const STAGE_LIST = sql.raw(
  BOX_BUILD_COSTING_STAGES.map((stage) => `'${stage}'`).join(', '),
);

/**
 * boxbuild_costing_sheets — one SKU's costing workbook on a customer's box build project.
 *
 * `data` is the sheet as the preparer typed it and `result` the engine's calculation of it, both
 * whole jsonb documents: the workbook is read and written as one thing (a save replaces it), and
 * its 1,000 BOM lines are not rows anything queries on their own. `result` is stored rather than
 * computed on read so a list can show every sheet's price without running the engine per row, and
 * so the check can prove the stored figures still match a fresh run. The server always computes
 * it; a client never sends one.
 *
 * `revision` counts reopenings, not saves: a revision is what was checked and what was sent.
 * Saves inside one revision are told apart by `updated_at`, which is also the optimistic
 * concurrency token a save must present.
 */
export const boxbuildCostingSheets = pgTable(
  'boxbuild_costing_sheets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // The customer's box build project. Cascades: the costing has no meaning without it.
    projectId: uuid('project_id')
      .notNull()
      .references(() => boxbuildProjects.id, { onDelete: 'cascade' }),
    // The VENDOR org whose costing this is — the tenant every read is scoped by.
    vendorOrgId: uuid('vendor_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),

    title: text('title').notNull(),
    skuCode: text('sku_code').notNull(),
    // Which workbook layout `data` follows, so a later template can be told apart from this one.
    templateKey: text('template_key').notNull(),
    stage: text('stage').$type<BoxBuildCostingStage>().notNull().default('calculation'),
    revision: integer('revision').notNull().default(1),

    data: jsonb('data').$type<CostingSheetData>().notNull(),
    result: jsonb('result').$type<CostingResult>().notNull(),
    checkResult: jsonb('check_result').$type<CostingCheckRecord>(),

    // The revision that is in (or was last in) the quote forwarded to the customer. Null until
    // the sheet is first sent; kept through a reopen so "changed since sent" can be shown.
    sentRevision: integer('sent_revision'),

    // Who prepared the revision (the creator, then whoever submits it for checking) and who
    // approved it. Set null on delete: a departed member must not take the record with them.
    preparedByMembershipId: uuid('prepared_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    checkedByMembershipId: uuid('checked_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    checkedAt: timestamp('checked_at', { withTimezone: true }),
    sentAt: timestamp('sent_at', { withTimezone: true }),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('boxbuild_costing_sheets_stage_valid', sql`${t.stage} IN (${STAGE_LIST})`),
    check('boxbuild_costing_sheets_revision_positive', sql`${t.revision} >= 1`),
    // A sheet can only have been sent at a revision it has already reached.
    check(
      'boxbuild_costing_sheets_sent_revision_range',
      sql`${t.sentRevision} IS NULL OR ${t.sentRevision} BETWEEN 1 AND ${t.revision}`,
    ),
    // Every read is "this vendor org's sheets on this project".
    index('idx_boxbuild_costing_sheets_project_vendor').on(t.projectId, t.vendorOrgId),
  ],
);

/**
 * boxbuild_costing_events — the append-only history of the sheets above, written in the same
 * transaction as each change (the house pattern; there is no `audit_log` table).
 *
 * `sheet_id` is deliberately NOT a foreign key: a `deleted` event describes a sheet that no longer
 * exists, and a cascade would erase the very row recording that it went — the reason
 * `boxbuild_requirement_query_events.query_id` is not one either. The project FK does cascade: a
 * deleted project takes its costing history with it.
 */
export const boxbuildCostingEvents = pgTable(
  'boxbuild_costing_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sheetId: uuid('sheet_id').notNull(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => boxbuildProjects.id, { onDelete: 'cascade' }),
    vendorOrgId: uuid('vendor_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    actorMembershipId: uuid('actor_membership_id').references(() => memberships.id, {
      onDelete: 'set null',
    }),
    kind: text('kind').$type<BoxBuildCostingEventKind>().notNull(),
    // The sheet's revision when the event happened (after it, for a reopen).
    revision: integer('revision').notNull(),
    note: text('note'),
    // What the event needs to be read later: the unit price a save left, the offer a send wrote.
    payload: jsonb('payload').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // One sheet's timeline, oldest first.
    index('idx_boxbuild_costing_events_sheet').on(t.sheetId, t.createdAt),
    index('idx_boxbuild_costing_events_project').on(t.projectId, t.vendorOrgId),
  ],
);

export type BoxBuildCostingSheetRow = typeof boxbuildCostingSheets.$inferSelect;
export type NewBoxBuildCostingSheet = typeof boxbuildCostingSheets.$inferInsert;
export type BoxBuildCostingEventRow = typeof boxbuildCostingEvents.$inferSelect;
export type NewBoxBuildCostingEvent = typeof boxbuildCostingEvents.$inferInsert;
