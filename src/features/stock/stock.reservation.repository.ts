import {
  and,
  asc,
  desc,
  eq,
  inArray,
  lt,
  ne,
  not,
  sql,
  type Column,
  type SQL,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbClient } from '../../db/client.js';
import { memberships, organizations, users } from '../../db/schema/identity.js';
import { materials } from '../../db/schema/inventory.js';
import { orders } from '../../db/schema/orders.js';
import {
  assemblyProjects,
  boxbuildProjects,
  projects,
  sourcingProjects,
} from '../../db/schema/projects.js';
import { rfqRecipients } from '../../db/schema/rfq.js';
import { stockReservationEvents, stockReservations } from '../../db/schema/stock.js';
import type { StockReservationStatus } from '../../shared/constants/constants.js';

export type ReservationListFilters = {
  ids?: string[];
  projectId?: string;
  materialId?: string;
  customerOrgId?: string;
  statuses: StockReservationStatus[];
  // Only rows whose hold ended before this moment.
  holdBefore?: Date;
  createdByMembershipId?: string;
  limit: number;
  offset: number;
};

// A project's name lives on its type's own detail table, as the stock demand reads it.
const PROJECT_NAME = sql<string>`coalesce(${sourcingProjects.name}, ${assemblyProjects.name},
  ${boxbuildProjects.projectName}, 'Project')`;

/**
 * Whether a vendor's reservations for a project are LOCKED: the customer accepted this vendor's
 * quote, and the order it led to is still live (or not yet raised).
 *
 * From that moment the stock is promised to a confirmed order, so it may not be lowered, released
 * or added to by hand, and the nightly expiry leaves it alone. A closed, cancelled or expired
 * order ends the promise and unlocks it. Raw EXISTS on purpose: three correlated checks against
 * two tables read far more plainly as SQL than as nested builders.
 */
const lockedFor = (projectId: Column | SQL, vendorOrgId: Column | SQL) =>
  sql<boolean>`(EXISTS (
      SELECT 1 FROM ${rfqRecipients} r
      WHERE r.project_id = ${projectId} AND r.vendor_org_id = ${vendorOrgId}
        AND r.status = 'accepted'
    ) AND (
      NOT EXISTS (
        SELECT 1 FROM ${orders} o
        WHERE o.project_id = ${projectId} AND o.seller_org_id = ${vendorOrgId}
      ) OR EXISTS (
        SELECT 1 FROM ${orders} o
        WHERE o.project_id = ${projectId} AND o.seller_org_id = ${vendorOrgId}
          AND o.status IN ('draft', 'open')
      )
    ))`;

// Members are named twice on a row — who made it and who last changed it — so each needs its
// own alias of the membership and user tables.
const createdMember = alias(memberships, 'created_member');
const createdUser = alias(users, 'created_user');
const updatedMember = alias(memberships, 'updated_member');
const updatedUser = alias(users, 'updated_user');

/**
 * Data access for stock reservations: the only code that writes `stock_reservations` and its
 * events. Every query is scoped by the org holding the stock. (The inventory list sums live rows
 * in its own query, as it does stock positions, to stay one round trip.)
 */
export const createStockReservationRepository = (db: DbClient) => ({
  /**
   * Lock the item for the rest of the transaction, and confirm the org owns it.
   *
   * Every reservation of one item is checked against the same free figure, so two people
   * reserving the last 100 must take turns: the second waits here until the first commits, then
   * reads stock the first has already claimed. Locking the item rather than the org means
   * reserving a resistor never waits on someone reserving a capacitor.
   */
  lockMaterial: async (orgId: string, materialId: string) => {
    const rows = await db.orm
      .select({ id: materials.id })
      .from(materials)
      .where(and(eq(materials.id, materialId), eq(materials.orgId, orgId)))
      .for('update');
    return rows[0];
  },

  /** The live reservation of this item for this project, if there is one. */
  findActive: async (orgId: string, materialId: string, projectId: string) => {
    const rows = await db.orm
      .select()
      .from(stockReservations)
      .where(
        and(
          eq(stockReservations.orgId, orgId),
          eq(stockReservations.materialId, materialId),
          eq(stockReservations.projectId, projectId),
          eq(stockReservations.status, 'active'),
        ),
      );
    return rows[0];
  },

  findById: async (orgId: string, id: string) => {
    const rows = await db.orm
      .select()
      .from(stockReservations)
      .where(and(eq(stockReservations.orgId, orgId), eq(stockReservations.id, id)));
    return rows[0];
  },

  /**
   * How much of each item is held, across every project or every project but one.
   *
   * One grouped sum over the partial index on active rows, so it costs the same however many
   * projects hold the item.
   */
  sumActiveByMaterial: async (
    orgId: string,
    materialIds: string[],
    exceptProjectId?: string,
  ): Promise<{ materialId: string; reserved: number }[]> => {
    if (materialIds.length === 0) return [];
    return db.orm
      .select({
        materialId: stockReservations.materialId,
        reserved: sql<number>`coalesce(sum(${stockReservations.quantity}), 0)::int`,
      })
      .from(stockReservations)
      .where(
        and(
          eq(stockReservations.orgId, orgId),
          eq(stockReservations.status, 'active'),
          inArray(stockReservations.materialId, materialIds),
          exceptProjectId ? ne(stockReservations.projectId, exceptProjectId) : undefined,
        ),
      )
      .groupBy(stockReservations.materialId);
  },

  /**
   * Live reservations whose hold ended before `now`: what the nightly expiry releases. Across
   * every org — the job is the system's, not a tenant's — and capped, so one run never loads an
   * unbounded list; the next run picks up the rest.
   */
  listPastHold: async (now: Date, limit: number) =>
    db.orm
      .select({
        id: stockReservations.id,
        orgId: stockReservations.orgId,
        materialId: stockReservations.materialId,
        projectId: stockReservations.projectId,
        quantity: stockReservations.quantity,
        holdUntil: stockReservations.holdUntil,
      })
      .from(stockReservations)
      .where(
        and(
          eq(stockReservations.status, 'active'),
          lt(stockReservations.holdUntil, now),
          // A won order's stock is not released by a date.
          not(lockedFor(stockReservations.projectId, stockReservations.orgId)),
        ),
      )
      .orderBy(asc(stockReservations.holdUntil), asc(stockReservations.id))
      .limit(limit),

  /**
   * How much of each item the given projects' reservations have USED — shipped against them — by
   * project and item. Read from the history, because a used-up reservation keeps no quantity of
   * its own: what it gave is what its `consumed` events took.
   */
  sumConsumedForProjects: async (orgId: string, projectIds: string[]) => {
    if (projectIds.length === 0) return [];
    return db.orm
      .select({
        projectId: stockReservations.projectId,
        materialId: stockReservations.materialId,
        used: sql<number>`coalesce(sum(${stockReservationEvents.quantityBefore} - ${stockReservationEvents.quantityAfter}), 0)::int`,
      })
      .from(stockReservationEvents)
      .innerJoin(
        stockReservations,
        and(
          eq(stockReservations.id, stockReservationEvents.reservationId),
          eq(stockReservations.orgId, stockReservationEvents.orgId),
        ),
      )
      .where(
        and(
          eq(stockReservationEvents.orgId, orgId),
          eq(stockReservationEvents.action, 'consumed'),
          inArray(stockReservations.projectId, projectIds),
        ),
      )
      .groupBy(stockReservations.projectId, stockReservations.materialId);
  },

  /** Whether this vendor's reservations for the project are locked (see `lockedFor`). */
  isLocked: async (vendorOrgId: string, projectId: string): Promise<boolean> => {
    const [row] = await db.orm
      .select({ locked: lockedFor(sql`${projectId}::uuid`, sql`${vendorOrgId}::uuid`) })
      .from(organizations)
      .where(eq(organizations.id, vendorOrgId));
    return row?.locked ?? false;
  },

  /** Every live reservation the given projects hold, for the stock check's lines. */
  listActiveForProjects: async (orgId: string, projectIds: string[]) => {
    if (projectIds.length === 0) return [];
    return db.orm
      .select({
        id: stockReservations.id,
        projectId: stockReservations.projectId,
        materialId: stockReservations.materialId,
        quantity: stockReservations.quantity,
        holdUntil: stockReservations.holdUntil,
        note: stockReservations.note,
      })
      .from(stockReservations)
      .where(
        and(
          eq(stockReservations.orgId, orgId),
          inArray(stockReservations.projectId, projectIds),
          eq(stockReservations.status, 'active'),
        ),
      );
  },

  insert: async (values: typeof stockReservations.$inferInsert) => {
    const [row] = await db.orm.insert(stockReservations).values(values).returning();
    return row!;
  },

  /** Change a live row's quantity, note or hold date. Undefined if it is no longer live. */
  update: async (
    orgId: string,
    id: string,
    patch: {
      quantity: number;
      note: string | null;
      holdUntil: Date | null;
      updatedByMembershipId: string | null;
    },
  ) => {
    const [row] = await db.orm
      .update(stockReservations)
      .set({ ...patch, updatedAt: new Date() })
      .where(
        and(
          eq(stockReservations.orgId, orgId),
          eq(stockReservations.id, id),
          eq(stockReservations.status, 'active'),
        ),
      )
      .returning();
    return row;
  },

  /**
   * Take a live row out of `active`. Its quantity drops to zero so a closed row can never be
   * summed by mistake; the event written beside it keeps the figure that was released.
   */
  close: async (
    orgId: string,
    id: string,
    status: Exclude<StockReservationStatus, 'active'>,
    membershipId: string | null,
  ) => {
    const now = new Date();
    const [row] = await db.orm
      .update(stockReservations)
      .set({
        status,
        quantity: 0,
        releasedAt: now,
        updatedAt: now,
        updatedByMembershipId: membershipId,
      })
      .where(
        and(
          eq(stockReservations.orgId, orgId),
          eq(stockReservations.id, id),
          eq(stockReservations.status, 'active'),
        ),
      )
      .returning();
    return row;
  },

  insertEvent: async (values: typeof stockReservationEvents.$inferInsert) => {
    await db.orm.insert(stockReservationEvents).values(values);
  },

  /**
   * Reservations with their item and project, most recently changed first, and how many the
   * filter matches in all. The project is often another org's: its name, customer and this org's
   * RFQ status are joined here so a list never fetches them row by row.
   */
  list: async (orgId: string, filters: ReservationListFilters) => {
    const rows = await db.orm
      .select({
        id: stockReservations.id,
        materialId: stockReservations.materialId,
        materialCode: materials.materialCode,
        materialName: materials.name,
        mpn: sql<string | null>`${materials.specs}->>'mpn'`,
        projectId: stockReservations.projectId,
        projectType: projects.type,
        projectName: PROJECT_NAME,
        customerOrgId: projects.orgId,
        customerName: organizations.name,
        // Null only if the project is no longer shared with this vendor.
        rfqStatus: rfqRecipients.status,
        quantity: stockReservations.quantity,
        status: stockReservations.status,
        holdUntil: stockReservations.holdUntil,
        note: stockReservations.note,
        createdByName: createdUser.fullName,
        updatedByName: updatedUser.fullName,
        createdAt: stockReservations.createdAt,
        updatedAt: stockReservations.updatedAt,
        releasedAt: stockReservations.releasedAt,
        locked: lockedFor(stockReservations.projectId, stockReservations.orgId),
        total: sql<number>`(count(*) over ())::int`,
      })
      .from(stockReservations)
      .innerJoin(
        materials,
        and(
          eq(materials.id, stockReservations.materialId),
          eq(materials.orgId, stockReservations.orgId),
        ),
      )
      .innerJoin(projects, eq(projects.id, stockReservations.projectId))
      .innerJoin(organizations, eq(organizations.id, projects.orgId))
      .leftJoin(sourcingProjects, eq(sourcingProjects.id, projects.id))
      .leftJoin(assemblyProjects, eq(assemblyProjects.id, projects.id))
      .leftJoin(boxbuildProjects, eq(boxbuildProjects.id, projects.id))
      .leftJoin(
        rfqRecipients,
        and(
          eq(rfqRecipients.projectId, stockReservations.projectId),
          eq(rfqRecipients.vendorOrgId, stockReservations.orgId),
        ),
      )
      .leftJoin(
        createdMember,
        eq(createdMember.id, stockReservations.createdByMembershipId),
      )
      .leftJoin(createdUser, eq(createdUser.id, createdMember.userId))
      .leftJoin(
        updatedMember,
        eq(updatedMember.id, stockReservations.updatedByMembershipId),
      )
      .leftJoin(updatedUser, eq(updatedUser.id, updatedMember.userId))
      .where(
        and(
          eq(stockReservations.orgId, orgId),
          inArray(stockReservations.status, filters.statuses),
          filters.ids ? inArray(stockReservations.id, filters.ids) : undefined,
          filters.projectId
            ? eq(stockReservations.projectId, filters.projectId)
            : undefined,
          filters.materialId
            ? eq(stockReservations.materialId, filters.materialId)
            : undefined,
          filters.customerOrgId ? eq(projects.orgId, filters.customerOrgId) : undefined,
          filters.holdBefore
            ? lt(stockReservations.holdUntil, filters.holdBefore)
            : undefined,
          filters.createdByMembershipId
            ? eq(stockReservations.createdByMembershipId, filters.createdByMembershipId)
            : undefined,
        ),
      )
      .orderBy(desc(stockReservations.updatedAt), asc(stockReservations.id))
      .limit(filters.limit)
      .offset(filters.offset);

    return {
      rows: rows.map(({ total: _total, ...row }) => row),
      total: rows[0]?.total ?? 0,
    };
  },

  /** The history of the given reservations, oldest first. */
  listEvents: async (orgId: string, reservationIds: string[]) => {
    if (reservationIds.length === 0) return [];
    const member = alias(memberships, 'event_member');
    const user = alias(users, 'event_user');
    return db.orm
      .select({
        id: stockReservationEvents.id,
        reservationId: stockReservationEvents.reservationId,
        action: stockReservationEvents.action,
        quantityBefore: stockReservationEvents.quantityBefore,
        quantityAfter: stockReservationEvents.quantityAfter,
        note: stockReservationEvents.note,
        byName: user.fullName,
        createdAt: stockReservationEvents.createdAt,
      })
      .from(stockReservationEvents)
      .leftJoin(member, eq(member.id, stockReservationEvents.membershipId))
      .leftJoin(user, eq(user.id, member.userId))
      .where(
        and(
          eq(stockReservationEvents.orgId, orgId),
          inArray(stockReservationEvents.reservationId, reservationIds),
        ),
      )
      .orderBy(asc(stockReservationEvents.createdAt), asc(stockReservationEvents.id));
  },

  /**
   * One item's reservation history across every project, newest first, with the project's name
   * and how many events there are in all — the part page's History.
   */
  listEventsForMaterial: async (
    orgId: string,
    materialId: string,
    page: { limit: number; offset: number },
  ) => {
    const member = alias(memberships, 'event_member');
    const user = alias(users, 'event_user');
    const rows = await db.orm
      .select({
        id: stockReservationEvents.id,
        reservationId: stockReservationEvents.reservationId,
        action: stockReservationEvents.action,
        quantityBefore: stockReservationEvents.quantityBefore,
        quantityAfter: stockReservationEvents.quantityAfter,
        note: stockReservationEvents.note,
        byName: user.fullName,
        createdAt: stockReservationEvents.createdAt,
        projectId: stockReservations.projectId,
        projectName: PROJECT_NAME,
        total: sql<number>`(count(*) over ())::int`,
      })
      .from(stockReservationEvents)
      .innerJoin(
        stockReservations,
        and(
          eq(stockReservations.id, stockReservationEvents.reservationId),
          eq(stockReservations.orgId, stockReservationEvents.orgId),
        ),
      )
      .innerJoin(projects, eq(projects.id, stockReservations.projectId))
      .leftJoin(sourcingProjects, eq(sourcingProjects.id, projects.id))
      .leftJoin(assemblyProjects, eq(assemblyProjects.id, projects.id))
      .leftJoin(boxbuildProjects, eq(boxbuildProjects.id, projects.id))
      .leftJoin(member, eq(member.id, stockReservationEvents.membershipId))
      .leftJoin(user, eq(user.id, member.userId))
      .where(
        and(
          eq(stockReservationEvents.orgId, orgId),
          eq(stockReservations.materialId, materialId),
        ),
      )
      .orderBy(desc(stockReservationEvents.createdAt), desc(stockReservationEvents.id))
      .limit(page.limit)
      .offset(page.offset);
    return {
      rows: rows.map(({ total: _total, ...row }) => row),
      total: rows[0]?.total ?? 0,
    };
  },
});

export type StockReservationRepository = ReturnType<
  typeof createStockReservationRepository
>;
export type ReservationListRow = Awaited<
  ReturnType<StockReservationRepository['list']>
>['rows'][number];
export type ReservationEventRow = Awaited<
  ReturnType<StockReservationRepository['listEvents']>
>[number];
export type ReservationRow = NonNullable<
  Awaited<ReturnType<StockReservationRepository['findById']>>
>;
