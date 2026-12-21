import { and, eq, getTableColumns } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  boxbuildRecordEvents,
  boxbuildVendorRecords,
  memberships,
  users,
  type BoxBuildVendorRecordRow,
  type NewBoxBuildRecordEvent,
  type NewBoxBuildVendorRecord,
} from '../../db/schema/index.js';
import type { BoxBuildVendorRecordKind } from '../../shared/constants/constants.js';

/** A record row without its document — what a write locks, checks and returns. */
export type VendorRecordHeader = Omit<BoxBuildVendorRecordRow, 'data'>;

/** A record with the name of who last saved it (membership -> user). */
export type VendorRecordView = BoxBuildVendorRecordRow & { updatedByName: string | null };

/** What a save writes over a record. */
export type VendorRecordSave = Pick<
  NewBoxBuildVendorRecord,
  'title' | 'data' | 'revision' | 'updatedByMembershipId' | 'updatedAt'
>;

export type NewRecordEvent = Omit<NewBoxBuildRecordEvent, 'id' | 'createdAt'>;

/**
 * Box build vendor record data access — the only place `boxbuild_vendor_records` is touched. Every
 * read and write is scoped by (project, VENDOR org, kind): a record is that vendor's own, and
 * another vendor's on the same project resolves to nothing. The service has already passed the
 * project's RFQ-share gate.
 */
export const createBoxBuildVendorRecordRepository = (db: DbClient) => {
  const records = boxbuildVendorRecords;
  const { data: _data, ...headerColumns } = getTableColumns(records);
  const scope = (
    projectId: string,
    vendorOrgId: string,
    kind: BoxBuildVendorRecordKind,
  ) =>
    and(
      eq(records.projectId, projectId),
      eq(records.vendorOrgId, vendorOrgId),
      eq(records.kind, kind),
    );

  return {
    /** The org's record of a kind, whole and with names. Undefined before the first save. */
    findRecord: async (
      projectId: string,
      vendorOrgId: string,
      kind: BoxBuildVendorRecordKind,
    ): Promise<VendorRecordView | undefined> => {
      const [row] = await db.orm
        .select({
          ...getTableColumns(records),
          // The full name only, never the email.
          updatedByName: users.fullName,
        })
        .from(records)
        .leftJoin(memberships, eq(memberships.id, records.updatedByMembershipId))
        .leftJoin(users, eq(users.id, memberships.userId))
        .where(scope(projectId, vendorOrgId, kind))
        .limit(1);
      return row;
    },

    /** Lock the org's record of a kind for a save. Must run inside a transaction. */
    lockRecord: async (
      projectId: string,
      vendorOrgId: string,
      kind: BoxBuildVendorRecordKind,
    ): Promise<VendorRecordHeader | undefined> => {
      const [row] = await db.orm
        .select(headerColumns)
        .from(records)
        .where(scope(projectId, vendorOrgId, kind))
        .for('update');
      return row;
    },

    /** Create the record. Undefined when a concurrent first save committed first. */
    insertRecord: async (
      values: NewBoxBuildVendorRecord,
    ): Promise<VendorRecordHeader | undefined> => {
      const [row] = await db.orm
        .insert(records)
        .values(values)
        .onConflictDoNothing({
          target: [records.projectId, records.vendorOrgId, records.kind],
        })
        .returning(headerColumns);
      return row;
    },

    /** Replace a record the caller has locked. */
    saveRecord: async (
      recordId: string,
      values: VendorRecordSave,
    ): Promise<VendorRecordHeader | undefined> => {
      const [row] = await db.orm
        .update(records)
        .set(values)
        .where(eq(records.id, recordId))
        .returning(headerColumns);
      return row;
    },

    insertEvent: async (event: NewRecordEvent): Promise<void> => {
      await db.orm.insert(boxbuildRecordEvents).values(event);
    },
  };
};

export type BoxBuildVendorRecordRepository = ReturnType<
  typeof createBoxBuildVendorRecordRepository
>;
