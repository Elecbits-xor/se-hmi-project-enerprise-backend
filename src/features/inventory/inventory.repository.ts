import { and, asc, desc, eq, getTableColumns, ilike, or, sql } from 'drizzle-orm';
import createError from 'http-errors';
import type { DbClient } from '../../db/client.js';
import type { ComponentPackagingType } from '../../shared/constants/constants.js';
import {
  components,
  inventoryItemEvents,
  inventoryItemPackagings,
  inventoryItems,
  inventoryPartNumberSequences,
  memberships,
  users,
} from '../../db/schema/index.js';
import type { InventoryEventType } from './inventory.types.js';

/** Inventory data access — the only place this feature touches the DB. */
export type InventoryItemRow = typeof inventoryItems.$inferSelect;
export type InventoryPackagingRow = typeof inventoryItemPackagings.$inferSelect;

/**
 * An item row with its creator's name resolved through membership -> user. Every read
 * that becomes a response carries it, because the API reports the creator as
 * `{ id, name }` — an id alone would make the client fetch a member just to render a row.
 * Null when the membership has been removed (the FK is set-null), which is why the join
 * is LEFT and the name is nullable independently of the id.
 */
export type InventoryItemWithCreator = InventoryItemRow & {
  createdByName: string | null;
};

/** A summary row plus the two roll-ups the list renders, computed in SQL. */
export type InventoryItemSummaryRow = InventoryItemWithCreator & {
  totalStock: number;
  packagingCount: number;
};

/** An event joined to its author's name; `createdByMembershipId` null = the system. */
export type InventoryEventRow = typeof inventoryItemEvents.$inferSelect & {
  actorName: string | null;
};

/**
 * What the service supplies to create a part. The internal part number is NOT among them
 * — it is allocated from the org's counter inside the create transaction (see `create`),
 * so there is no way for a caller to supply or collide with one.
 */
export type NewInventoryItem = Omit<
  typeof inventoryItems.$inferInsert,
  'id' | 'createdAt' | 'updatedAt' | 'internalPartNumber' | 'internalPartNumberKey'
>;

/**
 * The only item fields an edit may touch.
 *
 * Both identifiers are absent by TYPE, not merely rejected by Zod: the request schema is
 * one boundary, and a repository that would happily accept `{ mpn }` leaves the guarantee
 * resting on nobody calling it that way. `internal_part_number` is server-allocated, and
 * `mpn` is what the catalog link and the automatic-receipt match resolve from.
 */
export type InventoryItemEdit = Partial<
  Pick<typeof inventoryItems.$inferInsert, 'manufacturer' | 'description' | 'location'>
>;

/** How many digits a generated internal part number is padded to — IPN-000001. Six
 *  carries an org to a million parts before the width changes, and a fixed width is what
 *  makes the numbers sort lexically the way they sort numerically. */
const IPN_PAD = 6;

/** What the service supplies for one packaging form; the item link is added here. */
export type NewPackaging = Omit<
  typeof inventoryItemPackagings.$inferInsert,
  'id' | 'inventoryItemId' | 'orgId' | 'createdAt' | 'updatedAt'
>;

/** Escape LIKE/ILIKE metacharacters so a user's `%`/`_` match literally. */
const likePattern = (term: string): string =>
  `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

/**
 * Translate a unique-constraint violation into the 409 that names WHICH identity
 * collided. Both keys are per-org, and a caller who sent a duplicate internal part number
 * needs a different message from one who already stocks that MPN — so the constraint name
 * is read rather than collapsing both into one opaque conflict.
 */
const asConflict = (err: unknown): never => {
  const { code, constraint } = err as { code?: string; constraint?: string };
  if (code === '23505') {
    if (constraint === 'uq_inventory_items_org_mpn') {
      throw createError(409, 'This part is already in your inventory', {
        code: 'INVENTORY_MPN_EXISTS',
      });
    }
    // Unreachable in normal operation — internal part numbers are server-allocated from a
    // counter that only moves forward, and no endpoint accepts one. Kept as the backstop
    // for the case that WOULD produce a collision: a counter rolled back with a restore,
    // handing out a number an existing part already holds. Better a named 409 than a 500.
    if (constraint === 'uq_inventory_items_org_internal_pn') {
      throw createError(409, 'That internal part number is already in use', {
        code: 'INVENTORY_INTERNAL_PN_EXISTS',
      });
    }
    if (constraint === 'uq_inventory_packagings_item_packaging') {
      throw createError(409, 'That packaging form already exists for this part', {
        code: 'INVENTORY_PACKAGING_EXISTS',
      });
    }
  }
  throw err;
};

/**
 * Allocate the org's next internal part number — atomic, gap-free, concurrency-safe.
 *
 * One upsert does both jobs: it creates the org's series on first use and, on every call
 * after, bumps `next_value` under a row lock, which serializes concurrent allocations for
 * the same org. Mirrors the document numbering in payment.numbering.repository.ts.
 *
 * Takes the transaction rather than the pool on purpose: the number is allocated in the
 * SAME transaction that inserts the part, so a rollback releases it and the series never
 * gains a hole for a part that was never created.
 */
const allocateInternalPartNumber = async (
  tx: DbClient,
  orgId: string,
): Promise<string> => {
  const [row] = await tx.orm
    .insert(inventoryPartNumberSequences)
    .values({ orgId, nextValue: 1 })
    .onConflictDoUpdate({
      target: inventoryPartNumberSequences.orgId,
      // Keep the prefix set on first insert; just bump the counter.
      set: {
        nextValue: sql`${inventoryPartNumberSequences.nextValue} + 1`,
        updatedAt: new Date(),
      },
    })
    .returning({
      value: inventoryPartNumberSequences.nextValue,
      prefix: inventoryPartNumberSequences.prefix,
    });

  return `${row.prefix}${String(row.value).padStart(IPN_PAD, '0')}`;
};

/**
 * The full commercial terms of a packaging form, as stored.
 *
 * Written whole on the events where nothing else preserves them: a form's first
 * appearance, and its removal, after which the row is gone. The price ladder is included
 * for the same reason — the table only ever holds the CURRENT one, so if the opening terms
 * aren't in the history they exist nowhere once someone edits the price.
 */
const packagingTerms = (row: InventoryPackagingRow) => ({
  packaging: row.packaging,
  supplierPartNumber: row.supplierPartNumber,
  stock: row.stock,
  moq: row.moq,
  leadTimeDays: row.leadTimeDays,
  currency: row.currency,
  priceBreaks: row.priceBreaks,
});

/**
 * before/after for each field the request sent, values recorded whole.
 *
 * Whole values, not a `priceChanged` boolean: a flag says a price moved without saying
 * from what, which makes the one question a price history exists to answer unanswerable.
 * Keyed off what the request sent rather than a computed diff, so "sent the same value
 * again" still appears — the history records the action taken, not just its net effect.
 */
const changedTerms = (
  before: InventoryPackagingRow,
  after: InventoryPackagingRow,
  sent: Partial<NewPackaging>,
): Record<string, { from: unknown; to: unknown }> =>
  Object.fromEntries(
    Object.keys(sent).map((key) => [
      key,
      {
        from: before[key as keyof InventoryPackagingRow] ?? null,
        to: after[key as keyof InventoryPackagingRow] ?? null,
      },
    ]),
  );

/** Append one history row. Always called inside the transaction that made the change, so
 *  a change can never land without the record of who made it. */
const recordEvent = async (
  tx: DbClient,
  values: {
    inventoryItemId: string;
    orgId: string;
    eventType: InventoryEventType;
    createdByMembershipId: string | null;
    details?: unknown;
    note?: string | null;
  },
): Promise<void> => {
  await tx.orm.insert(inventoryItemEvents).values({
    inventoryItemId: values.inventoryItemId,
    orgId: values.orgId,
    eventType: values.eventType,
    createdByMembershipId: values.createdByMembershipId,
    details: values.details ?? null,
    note: values.note ?? null,
  });
};

export const createInventoryRepository = (db: DbClient) => ({
  /** The catalog id for a normalized MPN, if the global catalog knows the part. Used to
   *  link a new inventory row so it inherits datasheet/classification/HSN. */
  findComponentIdByMpnKey: async (mpnKey: string): Promise<string | undefined> => {
    const rows = await db.orm
      .select({ id: components.id })
      .from(components)
      .where(eq(components.mpnKey, mpnKey))
      .limit(1);
    return rows[0]?.id;
  },

  /**
   * Create a part and its initial packaging forms, in one transaction, with the
   * `item_created` event. All of it lands or none does — an item whose forms failed
   * halfway would report a stock total that was never true, and the internal part number
   * allocated below would be spent on a part that doesn't exist.
   */
  create: async (
    values: NewInventoryItem,
    packagings: NewPackaging[],
    membershipId: string,
  ): Promise<{ item: InventoryItemRow; packagings: InventoryPackagingRow[] }> =>
    db
      .transaction(async (tx) => {
        const internalPartNumber = await allocateInternalPartNumber(tx, values.orgId);

        const [item] = await tx.orm
          .insert(inventoryItems)
          .values({
            ...values,
            internalPartNumber,
            // Generated numbers are already normalized, but the key is derived the same
            // way a renamed one will be — so the two paths can't disagree about what the
            // uniqueness is computed from.
            internalPartNumberKey: internalPartNumber.trim().toLowerCase(),
          })
          .returning();

        const created = packagings.length
          ? await tx.orm
              .insert(inventoryItemPackagings)
              .values(
                packagings.map((p) => ({
                  ...p,
                  inventoryItemId: item.id,
                  orgId: item.orgId,
                })),
              )
              .returning()
          : [];

        await recordEvent(tx, {
          inventoryItemId: item.id,
          orgId: item.orgId,
          eventType: 'item_created',
          createdByMembershipId: membershipId,
          details: {
            mpn: item.mpn,
            internalPartNumber: item.internalPartNumber,
            // Full terms per form: this is where those forms first appeared, so it is the
            // only record of the price they were entered at.
            packagings: created.map(packagingTerms),
          },
        });

        return { item, packagings: created };
      })
      .catch(asConflict),

  /** One part, scoped to its org (tenant isolation on read), with its creator's name. */
  findById: async (
    orgId: string,
    id: string,
  ): Promise<InventoryItemWithCreator | undefined> => {
    const rows = await db.orm
      .select({
        ...getTableColumns(inventoryItems),
        createdByName: users.fullName,
      })
      .from(inventoryItems)
      // Left: the membership may be gone (set null on delete), and the part outlives it.
      .leftJoin(memberships, eq(memberships.id, inventoryItems.createdByMembershipId))
      .leftJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(inventoryItems.id, id), eq(inventoryItems.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  /** A part's packaging forms, oldest first. Scoped by org as well as item. */
  findPackagings: async (
    orgId: string,
    itemId: string,
  ): Promise<InventoryPackagingRow[]> =>
    db.orm
      .select()
      .from(inventoryItemPackagings)
      .where(
        and(
          eq(inventoryItemPackagings.inventoryItemId, itemId),
          eq(inventoryItemPackagings.orgId, orgId),
        ),
      )
      .orderBy(asc(inventoryItemPackagings.createdAt)),

  /**
   * A page of the org's inventory with its roll-ups. The totals come from a correlated
   * aggregate rather than a join, so a part with three forms stays one row and
   * `count(*)` on the page is not inflated by the join fan-out.
   */
  list: async (
    orgId: string,
    opts: {
      search?: string;
      inStock?: boolean;
      packaging?: ComponentPackagingType;
      lowStock?: boolean;
      sort: 'asc' | 'desc';
      limit: number;
      offset: number;
    },
  ): Promise<{ rows: InventoryItemSummaryRow[]; total: number }> => {
    const dir = opts.sort === 'asc' ? asc : desc;

    const totalStock = sql<number>`coalesce((
      select sum(${inventoryItemPackagings.stock})::int
      from ${inventoryItemPackagings}
      where ${inventoryItemPackagings.inventoryItemId} = ${inventoryItems.id}
    ), 0)`;
    const packagingCount = sql<number>`coalesce((
      select count(*)::int
      from ${inventoryItemPackagings}
      where ${inventoryItemPackagings.inventoryItemId} = ${inventoryItems.id}
    ), 0)`;

    const scope = and(
      eq(inventoryItems.orgId, orgId),
      opts.search
        ? or(
            ilike(inventoryItems.mpn, likePattern(opts.search)),
            ilike(inventoryItems.internalPartNumber, likePattern(opts.search)),
            ilike(inventoryItems.description, likePattern(opts.search)),
          )
        : undefined,
      // "Has any of it" — an EXISTS rather than a total > 0, so it can stop at the first
      // form holding stock and can use the partial in-stock index.
      opts.inStock === true
        ? sql`exists (
            select 1 from ${inventoryItemPackagings}
            where ${inventoryItemPackagings.inventoryItemId} = ${inventoryItems.id}
              and ${inventoryItemPackagings.stock} > 0
          )`
        : undefined,
      opts.inStock === false
        ? sql`not exists (
            select 1 from ${inventoryItemPackagings}
            where ${inventoryItemPackagings.inventoryItemId} = ${inventoryItems.id}
              and ${inventoryItemPackagings.stock} > 0
          )`
        : undefined,
      // "Held in this form at all" — the item matches if ANY of its forms is the one
      // asked for. The parameter is cast to the enum explicitly so Postgres compares
      // enum-to-enum rather than having to infer the type of a bare placeholder.
      opts.packaging
        ? sql`exists (
            select 1 from ${inventoryItemPackagings}
            where ${inventoryItemPackagings.inventoryItemId} = ${inventoryItems.id}
              and ${inventoryItemPackagings.packaging} = ${opts.packaging}::component_packaging
          )`
        : undefined,
      // The reorder list: any form sitting below the minimum the org will sell it in.
      // `moq IS NOT NULL` is load-bearing — a form with no MOQ declared has no threshold
      // to be under, and `stock < NULL` is NULL (never true) rather than a match, so
      // without the guard the filter would silently mean something narrower than it says.
      opts.lowStock === true
        ? sql`exists (
            select 1 from ${inventoryItemPackagings}
            where ${inventoryItemPackagings.inventoryItemId} = ${inventoryItems.id}
              and ${inventoryItemPackagings.moq} is not null
              and ${inventoryItemPackagings.stock} < ${inventoryItemPackagings.moq}
          )`
        : undefined,
      opts.lowStock === false
        ? sql`not exists (
            select 1 from ${inventoryItemPackagings}
            where ${inventoryItemPackagings.inventoryItemId} = ${inventoryItems.id}
              and ${inventoryItemPackagings.moq} is not null
              and ${inventoryItemPackagings.stock} < ${inventoryItemPackagings.moq}
          )`
        : undefined,
    );

    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select({
          id: inventoryItems.id,
          orgId: inventoryItems.orgId,
          componentId: inventoryItems.componentId,
          mpnKey: inventoryItems.mpnKey,
          mpn: inventoryItems.mpn,
          manufacturer: inventoryItems.manufacturer,
          internalPartNumber: inventoryItems.internalPartNumber,
          internalPartNumberKey: inventoryItems.internalPartNumberKey,
          description: inventoryItems.description,
          location: inventoryItems.location,
          createdByMembershipId: inventoryItems.createdByMembershipId,
          createdByName: users.fullName,
          createdAt: inventoryItems.createdAt,
          updatedAt: inventoryItems.updatedAt,
          totalStock,
          packagingCount,
        })
        .from(inventoryItems)
        // Resolve the creator's name via membership -> user (left: the membership may be
        // gone). Joined rather than fetched per row so the list stays one query.
        .leftJoin(memberships, eq(memberships.id, inventoryItems.createdByMembershipId))
        .leftJoin(users, eq(users.id, memberships.userId))
        .where(scope)
        // id is the unique tiebreaker: created_at can tie on bulk import, and with offset
        // paging a non-unique sort key can skip or duplicate rows across pages.
        .orderBy(dir(inventoryItems.createdAt), dir(inventoryItems.id))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(inventoryItems)
        .where(scope),
    ]);

    return { rows, total };
  },

  /** Update a part's descriptive fields and record it. Returns undefined if the org owns
   *  no such part, so the caller can 404 without a prior read. */
  update: async (
    orgId: string,
    id: string,
    values: InventoryItemEdit,
    membershipId: string,
  ): Promise<InventoryItemRow | undefined> =>
    db
      .transaction(async (tx) => {
        // FOR UPDATE for the same reason updatePackaging takes it: two concurrent edits
        // would otherwise both read the same `before` and each record a "from" that
        // disagrees with what the other actually replaced.
        const [before] = await tx.orm
          .select()
          .from(inventoryItems)
          .where(and(eq(inventoryItems.id, id), eq(inventoryItems.orgId, orgId)))
          .limit(1)
          .for('update');
        if (!before) return undefined;

        const [item] = await tx.orm
          .update(inventoryItems)
          .set({ ...values, updatedAt: new Date() })
          .where(and(eq(inventoryItems.id, id), eq(inventoryItems.orgId, orgId)))
          .returning();

        await recordEvent(tx, {
          inventoryItemId: id,
          orgId,
          eventType: 'item_updated',
          createdByMembershipId: membershipId,
          // Only what actually moved, with its previous value — the history is meant to
          // answer "what changed", which a full row snapshot buries.
          details: {
            changed: Object.fromEntries(
              Object.keys(values).map((k) => [
                k,
                {
                  from: before[k as keyof InventoryItemRow] ?? null,
                  to: item[k as keyof InventoryItemRow] ?? null,
                },
              ]),
            ),
          },
        });

        return item;
      })
      .catch(asConflict),

  /** Add a packaging form to a part, with its event. */
  addPackaging: async (
    orgId: string,
    itemId: string,
    values: NewPackaging,
    membershipId: string,
  ): Promise<InventoryPackagingRow> =>
    db
      .transaction(async (tx) => {
        const [packaging] = await tx.orm
          .insert(inventoryItemPackagings)
          .values({ ...values, inventoryItemId: itemId, orgId })
          .returning();

        await recordEvent(tx, {
          inventoryItemId: itemId,
          orgId,
          eventType: 'packaging_added',
          createdByMembershipId: membershipId,
          details: packagingTerms(packaging),
        });

        return packaging;
      })
      .catch(asConflict),

  /**
   * Update a form's stock and/or pricing, recording the before/after.
   *
   * The read is `FOR UPDATE`: two people correcting the same count would otherwise both
   * read 4,800 and both write their own answer, and the history would show two events
   * whose "from" values agree with neither the other nor the result. The row lock makes
   * the pair sequential, so each event's `from` is genuinely what the previous one left.
   */
  updatePackaging: async (
    orgId: string,
    itemId: string,
    packagingId: string,
    values: Partial<NewPackaging>,
    membershipId: string,
  ): Promise<InventoryPackagingRow | undefined> =>
    db
      .transaction(async (tx) => {
        const [before] = await tx.orm
          .select()
          .from(inventoryItemPackagings)
          .where(
            and(
              eq(inventoryItemPackagings.id, packagingId),
              eq(inventoryItemPackagings.inventoryItemId, itemId),
              eq(inventoryItemPackagings.orgId, orgId),
            ),
          )
          .limit(1)
          .for('update');
        if (!before) return undefined;

        const [packaging] = await tx.orm
          .update(inventoryItemPackagings)
          .set({ ...values, updatedAt: new Date() })
          // Re-stated rather than relying on the locked read above having proved ownership:
          // every write in this feature carries its own tenant predicate, so none of them
          // depends on a reader three lines up to stay correct.
          .where(
            and(
              eq(inventoryItemPackagings.id, packagingId),
              eq(inventoryItemPackagings.inventoryItemId, itemId),
              eq(inventoryItemPackagings.orgId, orgId),
            ),
          )
          .returning();

        await recordEvent(tx, {
          inventoryItemId: itemId,
          orgId,
          eventType: 'packaging_updated',
          createdByMembershipId: membershipId,
          details: {
            // Which pile this was about, named as it was BEFORE the edit — when the form
            // itself was reassigned, `changed.packaging` carries the move.
            packaging: before.packaging,
            changed: {
              ...changedTerms(before, packaging, values),
              // Always present, even when the request didn't touch it: the stock figure is
              // the thing the history exists to explain, so every entry states where it
              // stood.
              stock: { from: before.stock, to: packaging.stock },
            },
          },
        });

        return packaging;
      })
      .catch(asConflict),

  /** Remove a packaging form, recording what it held when it went. */
  removePackaging: async (
    orgId: string,
    itemId: string,
    packagingId: string,
    membershipId: string,
  ): Promise<boolean> =>
    db.transaction(async (tx) => {
      const [removed] = await tx.orm
        .delete(inventoryItemPackagings)
        .where(
          and(
            eq(inventoryItemPackagings.id, packagingId),
            eq(inventoryItemPackagings.inventoryItemId, itemId),
            eq(inventoryItemPackagings.orgId, orgId),
          ),
        )
        .returning();
      if (!removed) return false;

      await recordEvent(tx, {
        inventoryItemId: itemId,
        orgId,
        eventType: 'packaging_removed',
        createdByMembershipId: membershipId,
        // The whole row, because the row is gone: the stock it carried would otherwise
        // vanish from the totals with nothing explaining it, and the terms it was held at
        // are the last thing anyone can still ask about a form that no longer exists.
        details: packagingTerms(removed),
      });

      return true;
    }),

  /** A page of a part's history, newest first, with each author's name resolved. */
  listEvents: async (
    orgId: string,
    itemId: string,
    opts: { limit: number; offset: number },
  ): Promise<{ rows: InventoryEventRow[]; total: number }> => {
    const scope = and(
      eq(inventoryItemEvents.inventoryItemId, itemId),
      eq(inventoryItemEvents.orgId, orgId),
    );

    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select({
          id: inventoryItemEvents.id,
          inventoryItemId: inventoryItemEvents.inventoryItemId,
          orgId: inventoryItemEvents.orgId,
          eventType: inventoryItemEvents.eventType,
          createdByMembershipId: inventoryItemEvents.createdByMembershipId,
          details: inventoryItemEvents.details,
          note: inventoryItemEvents.note,
          createdAt: inventoryItemEvents.createdAt,
          actorName: users.fullName,
        })
        .from(inventoryItemEvents)
        // Left: the membership may be gone (set null), and a system event never had one.
        .leftJoin(
          memberships,
          eq(memberships.id, inventoryItemEvents.createdByMembershipId),
        )
        .leftJoin(users, eq(users.id, memberships.userId))
        .where(scope)
        .orderBy(desc(inventoryItemEvents.createdAt), desc(inventoryItemEvents.id))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(inventoryItemEvents)
        .where(scope),
    ]);

    return { rows, total };
  },
});

export type InventoryRepository = ReturnType<typeof createInventoryRepository>;
