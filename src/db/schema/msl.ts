import { sql } from 'drizzle-orm';
import {
  check,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  MSL_CODE_SLUG_MAX_LENGTH,
  MSL_FLOOR_LIFE_MAX_LENGTH,
  MSL_NAME_MAX_LENGTH,
} from '../../shared/constants/constants.js';
import { mslLevelStatus } from './enums.js';
import { memberships } from './identity.js';

/**
 * global_msl_levels — the moisture sensitivity levels a component can be classified at, and how
 * long each may sit on the floor once its dry bag is opened.
 *
 * Platform-wide and read by everyone, like the units and the packagings. The `global_` prefix is
 * the convention for those lists: it answers, in the name, the question every reader asks — this
 * one is NOT scoped by org, and only the platform writes it.
 *
 * **The set is not ours to invent.** J-STD-020 classifies a part into a level; J-STD-033 gives the
 * floor life. So the seed carries what the standard says, the platform may add a level if the
 * standard ever gains one, and nothing is deleted — a component classified years ago must keep
 * resolving.
 *
 * It is a table rather than free text on `components` because something has to READ it: IQC has to
 * answer "bake before use, and for how long" from the level alone, and `MSL3`, `msl 3` and
 * `3 (168 Hours)` are three spellings of one answer. `components` keeps the supplier's own string
 * beside the resolved level, so a normaliser that gets it wrong can be re-run without refetching.
 */
/**
 * A moisture sensitivity level as a QUOTE states it, frozen from `global_msl_levels` at save —
 * the same contract as the UOM and packaging snapshots. Frozen rather than referenced so that
 * withdrawing a level later does not rewrite what a vendor said they were supplying.
 */
export type QuoteMslSnapshot = {
  id: string;
  code: string;
  name: string;
};

export const globalMslLevels = pgTable(
  'global_msl_levels',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    /**
     * DERIVED from the name, which already carries the prefix: 'MSL 5A' becomes `msl-5a`, and
     * 'Not Applicable' becomes `msl-not-applicable`. Frozen at creation — rows elsewhere resolve
     * through it, and a normaliser maps a supplier's string onto it.
     */
    code: text('code').notNull(),

    // What a human reads: 'MSL 3'. The standard's own wording, not ours.
    name: text('name').notNull(),

    /**
     * How long the part may stay out of the dry bag at ≤30 °C / 60% RH — '168 hours (7 days)',
     * 'Unlimited', or the instruction for MSL 6 ('bake before use'). Text rather than a duration
     * because the standard states two of them as sentences, not numbers, and nothing computes with
     * it yet: when a bake rule needs arithmetic it gets its own column rather than parsing this.
     */
    floorLife: text('floor_life').notNull(),

    // The picker's help line. Null when nobody wrote one.
    description: text('description'),

    status: mslLevelStatus('status').notNull().default('active'),

    // The platform staff member who added it. Null for the levels the seed wrote; `set null`,
    // since losing the person cannot lose the level.
    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // One code names exactly one level, and it is what a component resolves through.
    unique('uq_global_msl_levels_code').on(t.code),
    // One display name, case-insensitively: a second 'MSL 3' is the first one entered twice.
    uniqueIndex('uq_global_msl_levels_name_lower').on(sql`lower(${t.name})`),
    /**
     * The code's shape, enforced in the database because it is the value other rows resolve
     * through: `msl-` then lower-case alphanumeric words separated by single hyphens.
     */
    check(
      'global_msl_levels_code_chk',
      sql`${t.code} ~ '^msl-[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(${t.code}) <= ${sql.raw(String(MSL_CODE_SLUG_MAX_LENGTH))}`,
    ),
    // Bounded and non-blank, against the same constants the request schemas validate with.
    check(
      'global_msl_levels_name_chk',
      sql`char_length(${t.name}) BETWEEN 1 AND ${sql.raw(String(MSL_NAME_MAX_LENGTH))} AND ${t.name} = btrim(${t.name})`,
    ),
    check(
      'global_msl_levels_floor_life_chk',
      sql`char_length(${t.floorLife}) BETWEEN 1 AND ${sql.raw(String(MSL_FLOOR_LIFE_MAX_LENGTH))} AND ${t.floorLife} = btrim(${t.floorLife})`,
    ),
    // The picker: the live levels.
    index('idx_global_msl_levels_status').on(t.status),
  ],
);

export type GlobalMslLevelRow = typeof globalMslLevels.$inferSelect;
