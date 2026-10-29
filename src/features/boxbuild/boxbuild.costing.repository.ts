import { and, asc, count, eq, getTableColumns, sql } from 'drizzle-orm';
import { alias, type SelectedFields } from 'drizzle-orm/pg-core';
import type { DbClient } from '../../db/client.js';
import {
  boxbuildCostingEvents,
  boxbuildCostingSheets,
  globalUoms,
  memberships,
  users,
  type BoxBuildCostingSheetRow,
  type NewBoxBuildCostingEvent,
  type NewBoxBuildCostingSheet,
} from '../../db/schema/index.js';
import type { CostingInputs, CostingSummary } from './boxbuild.costing.engine.js';

/** A sheet with the names of who prepared and who approved it (via membership -> user). */
export type CostingSheetView = BoxBuildCostingSheetRow & {
  preparedByName: string | null;
  checkedByName: string | null;
};

/** A sheet as the list reads it: everything but the workbook and its calculation, plus the few
 *  figures a card shows, lifted out of them in SQL. */
export type CostingSheetListRow = Omit<CostingSheetView, 'data' | 'result'> & {
  summary: CostingSummary;
  inputs: CostingInputs;
  bomLineCount: number;
};

/** The writable fields of a sheet after it exists. */
export type CostingSheetPatch = Partial<
  Omit<NewBoxBuildCostingSheet, 'id' | 'projectId' | 'vendorOrgId' | 'createdAt'>
>;

export type NewCostingEvent = Omit<NewBoxBuildCostingEvent, 'id' | 'createdAt'>;

// Both people a sheet names are memberships -> users, so each join needs its own alias.
const preparer = alias(memberships, 'costing_preparer');
const preparerUser = alias(users, 'costing_preparer_user');
const checker = alias(memberships, 'costing_checker');
const checkerUser = alias(users, 'costing_checker_user');

/**
 * Box build costing data access — the only place the costing tables are touched. Every read and
 * write is scoped by (project, VENDOR org): a costing sheet is the vendor's own working, and an
 * id lifted from another vendor's sheet resolves to nothing. The service has already passed the
 * project's RFQ gate before it gets here.
 */
export const createBoxBuildCostingRepository = (db: DbClient) => {
  const scope = (projectId: string, vendorOrgId: string) =>
    and(
      eq(boxbuildCostingSheets.projectId, projectId),
      eq(boxbuildCostingSheets.vendorOrgId, vendorOrgId),
    );

  const {
    data: _data,
    result: _result,
    ...headerColumns
  } = getTableColumns(boxbuildCostingSheets);

  const names = {
    // The full name only, never the email.
    preparedByName: preparerUser.fullName,
    checkedByName: checkerUser.fullName,
  };

  const withNames = <T extends SelectedFields>(columns: T) =>
    db.orm
      .select({ ...columns, ...names })
      .from(boxbuildCostingSheets)
      .leftJoin(preparer, eq(preparer.id, boxbuildCostingSheets.preparedByMembershipId))
      .leftJoin(preparerUser, eq(preparerUser.id, preparer.userId))
      .leftJoin(checker, eq(checker.id, boxbuildCostingSheets.checkedByMembershipId))
      .leftJoin(checkerUser, eq(checkerUser.id, checker.userId));

  return {
    /**
     * This org's sheets on the project, oldest first, without their workbooks. The card figures
     * are read out of the jsonb in SQL (a jsonb path is still the query builder) so the list
     * never ships a few hundred kilobytes per sheet just to show four numbers.
     */
    listSheets: async (
      projectId: string,
      vendorOrgId: string,
    ): Promise<CostingSheetListRow[]> =>
      withNames({
        ...headerColumns,
        summary: sql<CostingSummary>`${boxbuildCostingSheets.result} -> 'summary'`,
        inputs: sql<CostingInputs>`${boxbuildCostingSheets.data} -> 'inputs'`,
        bomLineCount: sql<number>`jsonb_array_length(${boxbuildCostingSheets.data} -> 'bomLines')`,
      })
        .where(scope(projectId, vendorOrgId))
        .orderBy(asc(boxbuildCostingSheets.createdAt), asc(boxbuildCostingSheets.id)),

    /** One sheet whole, with names. Undefined when it is not this org's sheet on this project. */
    findSheet: async (
      projectId: string,
      vendorOrgId: string,
      sheetId: string,
    ): Promise<CostingSheetView | undefined> => {
      const rows = await withNames(getTableColumns(boxbuildCostingSheets))
        .where(and(scope(projectId, vendorOrgId), eq(boxbuildCostingSheets.id, sheetId)))
        .limit(1);
      return rows[0];
    },

    /**
     * Lock one sheet for a change and return it as it stands under the lock. Every write of a
     * sheet takes this first, so a save and a submit (or two saves) cannot both pass their check
     * on the same state. No joins: Postgres will not lock the nullable side of an outer join.
     * Must run inside a transaction, or the lock is released as it is taken.
     */
    lockSheet: async (
      projectId: string,
      vendorOrgId: string,
      sheetId: string,
    ): Promise<BoxBuildCostingSheetRow | undefined> => {
      const rows = await db.orm
        .select()
        .from(boxbuildCostingSheets)
        .where(and(scope(projectId, vendorOrgId), eq(boxbuildCostingSheets.id, sheetId)))
        .for('update');
      return rows[0];
    },

    /**
     * Lock every sheet this org has on the project, in id order — what a send takes, since it
     * moves the sheets it includes to `sent` and the ones it leaves out back to `checked`. The
     * fixed order means two sends over overlapping sheets queue rather than deadlock.
     */
    lockProjectSheets: async (
      projectId: string,
      vendorOrgId: string,
    ): Promise<BoxBuildCostingSheetRow[]> =>
      db.orm
        .select()
        .from(boxbuildCostingSheets)
        .where(scope(projectId, vendorOrgId))
        .orderBy(asc(boxbuildCostingSheets.id))
        .for('update'),

    /** Sheets of this org on the project, whole — for a preview, which changes nothing. */
    findSheets: async (
      projectId: string,
      vendorOrgId: string,
    ): Promise<BoxBuildCostingSheetRow[]> =>
      db.orm
        .select()
        .from(boxbuildCostingSheets)
        .where(scope(projectId, vendorOrgId))
        .orderBy(asc(boxbuildCostingSheets.createdAt), asc(boxbuildCostingSheets.id)),

    countSheets: async (projectId: string, vendorOrgId: string): Promise<number> => {
      const [row] = await db.orm
        .select({ n: count() })
        .from(boxbuildCostingSheets)
        .where(scope(projectId, vendorOrgId));
      return row?.n ?? 0;
    },

    insertSheet: async (
      values: NewBoxBuildCostingSheet,
    ): Promise<BoxBuildCostingSheetRow> => {
      const [row] = await db.orm.insert(boxbuildCostingSheets).values(values).returning();
      // An insert with RETURNING always yields its row; an empty result would be a driver fault.
      if (!row) throw new Error('costing sheet insert returned no row');
      return row;
    },

    /** Write a change to a sheet the caller has locked. */
    updateSheet: async (
      sheetId: string,
      patch: CostingSheetPatch,
    ): Promise<BoxBuildCostingSheetRow | undefined> => {
      const [row] = await db.orm
        .update(boxbuildCostingSheets)
        .set(patch)
        .where(eq(boxbuildCostingSheets.id, sheetId))
        .returning();
      return row;
    },

    deleteSheet: async (sheetId: string): Promise<void> => {
      await db.orm
        .delete(boxbuildCostingSheets)
        .where(eq(boxbuildCostingSheets.id, sheetId));
    },

    insertEvents: async (events: NewCostingEvent[]): Promise<void> => {
      if (events.length === 0) return;
      await db.orm.insert(boxbuildCostingEvents).values(events);
    },

    /** The id of an ACTIVE unit by its code — the unit a send writes its sub-lines in. */
    findActiveUomId: async (code: string): Promise<string | undefined> => {
      const [row] = await db.orm
        .select({ id: globalUoms.id })
        .from(globalUoms)
        .where(and(eq(globalUoms.code, code), eq(globalUoms.status, 'active')))
        .limit(1);
      return row?.id;
    },
  };
};

export type BoxBuildCostingRepository = ReturnType<
  typeof createBoxBuildCostingRepository
>;
