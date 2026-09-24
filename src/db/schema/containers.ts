import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { containerStatus } from './enums.js';
import { memberships, organizations } from './identity.js';
import { globalPackagings } from './packaging.js';
import { bins } from './storage.js';
import { globalUoms } from './uom.js';

/**
 * containers — the movable carriers material actually sits in: trays, reels, tubes, magazines,
 * totes, boxes, pallets. The answer to docs/32 §5, and the layer the storage grid stopped at:
 * zone → aisle → rack → shelf → bin is where a thing IS, and a container is the thing that is
 * there.
 *
 * IT IS NOT A SIXTH LEVEL OF THE GRID, and that distinction is the whole reason this is its own
 * file rather than another table in `storage.ts`. A level cannot move. A tray is in bin
 * BIN-014 this morning, on the SMT line this afternoon and in a different warehouse next week,
 * carrying the same identity and the same printed label throughout — so its location is a
 * nullable `current_bin_id` that gets UPDATED, not a parent that defines it. Everything in
 * `storage.ts` is the opposite: a shelf's rack is part of what the shelf is.
 *
 * It holds NO QUANTITY AND NO CONTENTS COLUMNS. What is inside a carrier is a property of the
 * stock, not of the carrier, so it will be stock rows naming `container_id` (docs/35 §5) — and
 * keeping it that way is what makes "contents are read-only on the save path" structurally
 * true instead of a UI convention, because there is no column here to write contents into.
 * A container created through this table is therefore always empty by construction.
 *
 * Nothing is ever deleted: a receiving record names the tray material arrived in, so a cracked
 * reel leaves service as `status = 'disabled'`.
 */
export const containers = pgTable(
  'containers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),

    /**
     * WHAT KIND of carrier this is — tray, reel, tube, tote, pallet — as the id of a row in
     * `global_packagings`, NOT as an enum value here. A type is product-managed data: forms are added,
     * named in the platform's own words and retired, and none of that should be a migration.
     *
     * The column keeps the name it means to a container rather than being called `packaging_id`,
     * because `global_packagings` is the one list of physical forms material arrives in and only some of
     * those rows are things a carrier can BE: `pkg-reel` is a reel you can hold, while a form like
     * cut tape describes how parts were supplied. Which subset is selectable is a question for the
     * picker, and the FK deliberately does not try to answer it — a database constraint cannot
     * express it without splitting the flat list the packaging master went out of its way to keep.
     *
     * A PLAIN foreign key, not the composite one every tenant-scoped parent here gets, because
     * `global_packagings` is platform-wide and carries no `org_id` — the same reason `capacity_uom_id`
     * below is plain. `restrict` because a form is never deleted: last March's receiving record
     * names the form its goods arrived in, so retirement is `status = 'disabled'`, which stops new
     * references without stranding old ones.
     */
    containerTypeId: uuid('container_type_id')
      .notNull()
      .references(() => globalPackagings.id, { onDelete: 'restrict' }),

    /**
     * Generated from the per-org `container` counter in `org_code_sequences` (CNT-001) inside the
     * inserting transaction, never supplied, exactly as the grid levels are. This is the value
     * printed on the carrier and scanned off it, which is why a container is numbered like a
     * level even though it is not one. `container_code_key` is the normalized companion that
     * carries the uniqueness.
     */
    containerCode: text('container_code').notNull(),
    containerCodeKey: text('container_code_key').notNull(),

    /**
     * NULLABLE, and this is the one place a container deliberately differs from every level of
     * the grid, where `name` is NOT NULL. A zone is called "Raw Store" because people navigate
     * by the name; nobody names the four hundredth identical tray. A carrier is identified by
     * the code on it, so a name is an optional convenience ("blue ESD tote", "MSL reel A").
     */
    name: text('name'),

    /**
     * ONE current location, nullable. Null is not "nowhere by accident": it is a carrier in
     * transit between sites, out on the line, or not yet put away after arriving. The composite
     * FK below pairs it with `org_id` so a tray cannot be parked in another tenant's bin.
     *
     * Moving an EMPTY container is this column. Moving an occupied one is a stock movement,
     * because the quantity inside changes location too — that rule belongs to the posting path
     * (docs/35 §7) and is enforced there, not here; the database cannot see what is inside.
     */
    currentBinId: uuid('current_bin_id'),

    /**
     * How much the carrier holds, as a quantity AND the unit it is counted in — 1000 pcs for a
     * reel, 25 kg for a tote. A capacity without a unit is not a number, so the CHECK below
     * makes them both-or-neither.
     *
     * NULL means UNKNOWN and never unlimited. The distinction matters the day put-away wants to
     * refuse an overfill: an unknown capacity cannot refuse anything, and treating it as
     * infinite would turn "nobody measured this tote" into a licence to overfill it.
     *
     * `numeric` rather than an integer because a capacity is legitimately fractional in a weight
     * or a length unit; stock quantities themselves stay whole in their base unit.
     */
    capacityQuantity: numeric('capacity_quantity', { precision: 14, scale: 3 }),
    // Plain FK, not composite: `global_uoms` is platform-wide and has no `org_id` (see uom.ts).
    // `restrict` for the same reason `uom_requests.uom_id` uses it — units are never deleted,
    // and this must not become the exception that quietly erases what a capacity was measured in.
    capacityUomId: uuid('capacity_uom_id').references(() => globalUoms.id, {
      onDelete: 'restrict',
    }),

    /**
     * Whether the carrier itself is ESD-safe — a conductive tray or a shielded bag, as opposed
     * to plain cardboard. It is here because it is a property of the OBJECT, and a moisture- or
     * static-sensitive part is only protected if both the area and the thing it sits in are.
     *
     * There is deliberately no temperature or humidity band to match `zones`: an area
     * CONDITIONS its contents, a tray does not. A reel in a shielded bag is still at whatever
     * temperature the room is, so a band stored here would describe nothing and would invite a
     * put-away check that cannot mean anything.
     */
    isEsdProtected: boolean('is_esd_protected').notNull().default(false),

    // Whether more than one part number may share the carrier. Same default and same reasoning
    // as `bins.allows_mixed_items`: a single-part tray is what keeps a count meaningful, and the
    // rule is enforced on put-away because the database cannot see the current contents.
    allowsMixedItems: boolean('allows_mixed_items').notNull().default(false),

    // Free text about the carrier itself — "lid cracked, low priority", "belongs to customer
    // Acme, return with their consignment". Same reasoning and same non-searchability as
    // `plants.note`: it is read by a person looking at one row, so it is not indexed, and it is
    // also where the reason for a `disabled` container is written.
    note: text('note'),

    status: containerStatus('status').notNull().default('active'),

    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // NO ACTION rather than RESTRICT, for the reason spelled out in facilities.ts: RESTRICT is
    // checked immediately and so fires midway through the cascade that deleting an organization
    // starts, while NO ACTION defers to the end of the statement.
    foreignKey({
      columns: [t.currentBinId, t.orgId],
      foreignColumns: [bins.id, bins.orgId],
      name: 'containers_current_bin_fk',
    }),
    // A capacity is a quantity and a unit together, or neither, and a stated one is positive —
    // zero capacity is not a very small tray, it is a typo.
    check(
      'containers_capacity_chk',
      sql`num_nonnulls(${t.capacityQuantity}, ${t.capacityUomId}) <> 1
        AND (${t.capacityQuantity} IS NULL OR ${t.capacityQuantity} > 0)`,
    ),
    unique('uq_containers_org_code').on(t.orgId, t.containerCodeKey),
    // The composite-FK target for stock: a quantity names (container_id, org_id), so it cannot
    // be booked into a carrier belonging to anyone else.
    unique('uq_containers_id_org').on(t.id, t.orgId),
    // The list screen: an org's carriers, filtered by type and by whether they are in service.
    index('idx_containers_org_status').on(t.orgId, t.status, t.containerTypeId),
    // "What is parked in this bin" — the read put-away and a bin's detail view both do.
    index('idx_containers_current_bin').on(t.currentBinId),
  ],
);

export type ContainerRow = typeof containers.$inferSelect;
