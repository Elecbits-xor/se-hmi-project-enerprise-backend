import {
  and,
  asc,
  count,
  eq,
  getTableColumns,
  ilike,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  boxbuildProjectClosures,
  boxbuildRecordEvents,
  boxbuildTraceCartons,
  boxbuildTraceProfiles,
  boxbuildTraceUnits,
  memberships,
  organizations,
  users,
  type BoxBuildProjectClosureRow,
  type BoxBuildTraceCartonRow,
  type BoxBuildTraceProfileRow,
  type BoxBuildTraceUnitRow,
  type NewBoxBuildRecordEvent,
  type NewBoxBuildTraceCarton,
  type NewBoxBuildTraceUnit,
} from '../../db/schema/index.js';
import type {
  BoxBuildTraceStageStatus,
  BoxBuildTraceUnitStatus,
} from '../../shared/constants/constants.js';
import type { TraceStageDef } from './boxbuild.traceability.schema.js';

export type TraceProfileView = BoxBuildTraceProfileRow & { vendorOrgName: string };

/** A unit with its carton's dispatch, which is the unit's. */
export type TraceUnitView = BoxBuildTraceUnitRow & {
  dispatchInvoice: string | null;
  dispatchedOn: string | null;
};

export type TraceCartonView = BoxBuildTraceCartonRow & { unitsRecorded: number };

export type ClosureView = BoxBuildProjectClosureRow & {
  vendorOrgName: string;
  closedByName: string | null;
};

export type TraceStageCountRow = {
  key: string;
  status: BoxBuildTraceStageStatus;
  n: number;
};
export type TraceDispatchRow = {
  invoice: string | null;
  dispatchedOn: string | null;
  cartons: number;
  units: number;
};

/** The unit list's filters, as the query parsed them. */
export type TraceUnitFilter = {
  search?: string;
  status?: BoxBuildTraceUnitStatus;
  stage?: string;
  stageStatus?: BoxBuildTraceStageStatus;
  cartonId?: string;
};

export type TraceClosureValues = Pick<
  BoxBuildProjectClosureRow,
  | 'projectId'
  | 'vendorOrgId'
  | 'mode'
  | 'completedOn'
  | 'deliveredUnits'
  | 'note'
  | 'closedByMembershipId'
>;

export type NewTraceEvent = Omit<NewBoxBuildRecordEvent, 'id' | 'createdAt'>;

/** `%` and `_` are wildcards in LIKE; a search for "NASB_13" means the underscore. */
const likeContains = (value: string): string =>
  `%${value.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;

/**
 * Box build traceability data access — the only place the trace tables and project closures are
 * touched. Every read is by project: the service decides who may read it (the vendor that owns
 * the trace, or the customer whose project it is) before calling here.
 */
export const createBoxBuildTraceabilityRepository = (db: DbClient) => {
  const units = boxbuildTraceUnits;
  const cartons = boxbuildTraceCartons;
  const profiles = boxbuildTraceProfiles;
  const closures = boxbuildProjectClosures;

  const unitWhere = (projectId: string, filter: TraceUnitFilter): SQL | undefined => {
    const conditions: (SQL | undefined)[] = [eq(units.projectId, projectId)];
    if (filter.status) conditions.push(eq(units.status, filter.status));
    if (filter.cartonId) conditions.push(eq(units.cartonId, filter.cartonId));
    if (filter.stage) {
      // Containment matches the unit's entry for the stage, with the status when one is asked.
      const entry = filter.stageStatus
        ? { key: filter.stage, status: filter.stageStatus }
        : { key: filter.stage };
      conditions.push(sql`${units.stages} @> ${JSON.stringify([entry])}::jsonb`);
    }
    if (filter.search) {
      const pattern = likeContains(filter.search);
      conditions.push(
        or(
          ilike(units.imei, pattern),
          ilike(units.chipId, pattern),
          ilike(units.pcbId, pattern),
          ilike(units.batterySn, pattern),
          ilike(units.cableId, pattern),
          ilike(units.cartonId, pattern),
        ),
      );
    }
    return and(...conditions);
  };

  const selectUnitViews = () =>
    db.orm
      .select({
        ...getTableColumns(units),
        dispatchInvoice: cartons.dispatchInvoice,
        dispatchedOn: cartons.dispatchedOn,
      })
      .from(units)
      .leftJoin(
        cartons,
        and(eq(cartons.projectId, units.projectId), eq(cartons.cartonId, units.cartonId)),
      );

  return {
    // ── Profile ──────────────────────────────────────────────────────

    findProfile: async (projectId: string): Promise<TraceProfileView | undefined> => {
      const [row] = await db.orm
        .select({ ...getTableColumns(profiles), vendorOrgName: organizations.name })
        .from(profiles)
        .innerJoin(organizations, eq(organizations.id, profiles.vendorOrgId))
        .where(eq(profiles.projectId, projectId))
        .limit(1);
      return row;
    },

    /** Lock the project's trace for a change, so a batch and a setup cannot interleave. Must run
     *  inside a transaction. */
    lockProfile: async (
      projectId: string,
    ): Promise<BoxBuildTraceProfileRow | undefined> => {
      const [row] = await db.orm
        .select()
        .from(profiles)
        .where(eq(profiles.projectId, projectId))
        .for('update');
      return row;
    },

    /** Create the project's trace. Undefined when a concurrent setup committed first. */
    insertProfile: async (values: {
      projectId: string;
      vendorOrgId: string;
      stages: TraceStageDef[];
      updatedByMembershipId: string;
    }): Promise<BoxBuildTraceProfileRow | undefined> => {
      const [row] = await db.orm
        .insert(profiles)
        .values(values)
        .onConflictDoNothing({ target: profiles.projectId })
        .returning();
      return row;
    },

    updateProfile: async (
      profileId: string,
      values: { stages: TraceStageDef[]; updatedByMembershipId: string; updatedAt: Date },
    ): Promise<BoxBuildTraceProfileRow | undefined> => {
      const [row] = await db.orm
        .update(profiles)
        .set(values)
        .where(eq(profiles.id, profileId))
        .returning();
      return row;
    },

    /** The stage keys the project's units hold results for. */
    listUsedStageKeys: async (projectId: string): Promise<string[]> => {
      // Raw SQL: Drizzle has no expression for a set-returning jsonb function in FROM.
      const result = await db.query<{ key: string }>(
        `SELECT DISTINCT stage->>'key' AS key
           FROM boxbuild_trace_units u, jsonb_array_elements(u.stages) AS stage
          WHERE u.project_id = $1`,
        [projectId],
      );
      return result.map((row) => row.key);
    },

    // ── Batches ──────────────────────────────────────────────────────

    /** Create or replace cartons by carton id; counts how many were new. */
    upsertCartons: async (
      rows: NewBoxBuildTraceCarton[],
    ): Promise<{ created: number }> => {
      const written = await db.orm
        .insert(cartons)
        .values(rows)
        .onConflictDoUpdate({
          target: [cartons.projectId, cartons.cartonId],
          set: {
            packedAt: sql`excluded.packed_at`,
            unitCount: sql`excluded.unit_count`,
            standeePacks: sql`excluded.standee_packs`,
            dispatchInvoice: sql`excluded.dispatch_invoice`,
            dispatchedOn: sql`excluded.dispatched_on`,
            note: sql`excluded.note`,
            updatedAt: sql`excluded.updated_at`,
          },
        })
        // A row the insert created has no deleting transaction yet; one it updated has.
        .returning({ inserted: sql<boolean>`(xmax = 0)` });
      return { created: written.filter((row) => row.inserted).length };
    },

    /** Create or replace units by IMEI; counts how many were new. */
    upsertUnits: async (rows: NewBoxBuildTraceUnit[]): Promise<{ created: number }> => {
      const written = await db.orm
        .insert(units)
        .values(rows)
        .onConflictDoUpdate({
          target: [units.projectId, units.imei],
          set: {
            chipId: sql`excluded.chip_id`,
            pcbId: sql`excluded.pcb_id`,
            batterySn: sql`excluded.battery_sn`,
            cableId: sql`excluded.cable_id`,
            cartonId: sql`excluded.carton_id`,
            status: sql`excluded.status`,
            statusNote: sql`excluded.status_note`,
            stages: sql`excluded.stages`,
            updatedAt: sql`excluded.updated_at`,
          },
        })
        .returning({ inserted: sql<boolean>`(xmax = 0)` });
      return { created: written.filter((row) => row.inserted).length };
    },

    // ── Reads ────────────────────────────────────────────────────────

    countUnits: async (projectId: string, filter: TraceUnitFilter): Promise<number> => {
      const [row] = await db.orm
        .select({ n: count() })
        .from(units)
        .where(unitWhere(projectId, filter));
      return row?.n ?? 0;
    },

    /** One page of units in IMEI order. */
    listUnits: async (
      projectId: string,
      filter: TraceUnitFilter,
      page: { limit: number; offset: number },
    ): Promise<TraceUnitView[]> =>
      selectUnitViews()
        .where(unitWhere(projectId, filter))
        .orderBy(asc(units.imei))
        .limit(page.limit)
        .offset(page.offset),

    findUnit: async (
      projectId: string,
      imei: string,
    ): Promise<TraceUnitView | undefined> => {
      const [row] = await selectUnitViews()
        .where(and(eq(units.projectId, projectId), eq(units.imei, imei)))
        .limit(1);
      return row;
    },

    findCarton: async (
      projectId: string,
      cartonId: string,
    ): Promise<TraceCartonView | undefined> => {
      const [row] = await db.orm
        .select()
        .from(cartons)
        .where(and(eq(cartons.projectId, projectId), eq(cartons.cartonId, cartonId)))
        .limit(1);
      if (!row) return undefined;
      // A separate count, not a correlated subquery in the select list: Drizzle leaves a
      // single-table select's columns unqualified there, so the subquery would compare the units
      // table with itself and count every project's units.
      const [recorded] = await db.orm
        .select({ n: count() })
        .from(units)
        .where(and(eq(units.projectId, projectId), eq(units.cartonId, cartonId)));
      return { ...row, unitsRecorded: recorded?.n ?? 0 };
    },

    countUnitsByStatus: async (
      projectId: string,
    ): Promise<{ status: BoxBuildTraceUnitStatus; n: number }[]> =>
      db.orm
        .select({ status: units.status, n: count() })
        .from(units)
        .where(eq(units.projectId, projectId))
        .groupBy(units.status),

    countCartons: async (projectId: string): Promise<number> => {
      const [row] = await db.orm
        .select({ n: count() })
        .from(cartons)
        .where(eq(cartons.projectId, projectId));
      return row?.n ?? 0;
    },

    /** Per stage and result, how many units hold it. */
    countStageResults: async (projectId: string): Promise<TraceStageCountRow[]> => {
      // Raw SQL: an aggregate over a set-returning jsonb function, which Drizzle cannot express.
      const result = await db.query<TraceStageCountRow>(
        `SELECT stage->>'key' AS key, stage->>'status' AS status, count(*)::int AS n
           FROM boxbuild_trace_units u, jsonb_array_elements(u.stages) AS stage
          WHERE u.project_id = $1
          GROUP BY 1, 2`,
        [projectId],
      );
      return result;
    },

    /**
     * The cartons by the invoice they left on, with the traced units in them. A carton with no
     * invoice counts only while it holds units: a label superseded by a re-print holds none and
     * shipped nothing, so it is no dispatch.
     */
    listDispatches: async (projectId: string): Promise<TraceDispatchRow[]> => {
      // Raw SQL: a grouped aggregate over a joined per-carton count.
      const result = await db.query<TraceDispatchRow>(
        `SELECT c.dispatch_invoice AS invoice,
                to_char(c.dispatched_on, 'YYYY-MM-DD') AS "dispatchedOn",
                count(*)::int AS cartons,
                coalesce(sum(u.n), 0)::int AS units
           FROM boxbuild_trace_cartons c
           LEFT JOIN (
                SELECT carton_id, count(*) AS n
                  FROM boxbuild_trace_units
                 WHERE project_id = $1
                 GROUP BY carton_id
           ) u ON u.carton_id = c.carton_id
          WHERE c.project_id = $1
            AND (c.dispatch_invoice IS NOT NULL OR u.n IS NOT NULL)
          GROUP BY c.dispatch_invoice, c.dispatched_on
          ORDER BY c.dispatched_on NULLS LAST, c.dispatch_invoice NULLS LAST`,
        [projectId],
      );
      return result;
    },

    // ── Closure ──────────────────────────────────────────────────────

    findClosure: async (projectId: string): Promise<ClosureView | undefined> => {
      const [row] = await db.orm
        .select({
          ...getTableColumns(closures),
          vendorOrgName: organizations.name,
          // The full name only, never the email.
          closedByName: users.fullName,
        })
        .from(closures)
        .innerJoin(organizations, eq(organizations.id, closures.vendorOrgId))
        .leftJoin(memberships, eq(memberships.id, closures.closedByMembershipId))
        .leftJoin(users, eq(users.id, memberships.userId))
        .where(eq(closures.projectId, projectId))
        .limit(1);
      return row;
    },

    lockClosure: async (
      projectId: string,
    ): Promise<BoxBuildProjectClosureRow | undefined> => {
      const [row] = await db.orm
        .select()
        .from(closures)
        .where(eq(closures.projectId, projectId))
        .for('update');
      return row;
    },

    /** Create the closure, or replace the caller's own. The service checks whose it is under
     *  the project's phase lock, so no other vendor's closure can appear in between. */
    upsertClosure: async (values: TraceClosureValues): Promise<void> => {
      const now = new Date();
      await db.orm
        .insert(closures)
        .values({ ...values, createdAt: now, updatedAt: now })
        .onConflictDoUpdate({
          target: closures.projectId,
          set: {
            mode: values.mode,
            completedOn: values.completedOn,
            deliveredUnits: values.deliveredUnits,
            note: values.note,
            closedByMembershipId: values.closedByMembershipId,
            updatedAt: now,
          },
        });
    },

    deleteClosure: async (projectId: string): Promise<void> => {
      await db.orm.delete(closures).where(eq(closures.projectId, projectId));
    },

    insertEvent: async (event: NewTraceEvent): Promise<void> => {
      await db.orm.insert(boxbuildRecordEvents).values(event);
    },
  };
};

export type BoxBuildTraceabilityRepository = ReturnType<
  typeof createBoxBuildTraceabilityRepository
>;
