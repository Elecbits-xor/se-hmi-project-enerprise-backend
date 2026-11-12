import {
  and,
  desc,
  eq,
  ilike,
  inArray,
  isNull,
  or,
  sql,
  type AnyColumn,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbClient } from '../../db/client.js';
import {
  addresses,
  assemblyProjects,
  billingProfiles,
  boxbuildProjects,
  sourcingProjects,
  fabProjects,
  grnLines,
  grns,
  inwardLines,
  inwards,
  iqcTasks,
  ncrs,
  organizations,
  plants,
  shipments,
  vendorReturnNotes,
  warehouses,
  type AddressRow,
  type BillingProfileRow,
  type NewVendorReturnNoteRow,
  type VendorReturnNoteRow,
} from '../../db/schema/index.js';
import { allocateTaggedOrgCode } from '../org-codes/org-code.repository.js';
import type {
  ListEligibleNcrsQuery,
  ListVendorReturnNotesQuery,
} from './ncr.return-note.schema.js';

const vendorOrg = alias(organizations, 'return_vendor_org');
const warehouseAddress = alias(addresses, 'return_warehouse_address');
const plantAddress = alias(addresses, 'return_plant_address');

/** An address frozen onto a note: the `addresses` row's own keys, as `toAddressSnapshot` reads. */
export type StoredAddress = Record<string, string | null>;

const fromAddressRow = (row: AddressRow): StoredAddress => ({
  contactName: row.contactName,
  companyName: row.companyName,
  line1: row.line1,
  line2: row.line2,
  city: row.city,
  state: row.state,
  stateCode: row.stateCode,
  postalCode: row.postalCode,
  country: row.country,
  contactPhone: row.contactPhone,
});

// A billing profile carries the same address, under the company's legal name.
const fromBillingProfile = (row: BillingProfileRow): StoredAddress | null =>
  row.line1
    ? {
        contactName: null,
        companyName: row.legalName,
        line1: row.line1,
        line2: row.line2,
        city: row.city,
        state: row.state,
        stateCode: row.stateCode,
        postalCode: row.postalCode,
        country: row.country,
        contactPhone: row.phone,
      }
    : null;

const isStoredAddress = (value: unknown): value is StoredAddress =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/*
 * The project's name lives in whichever detail table matches its kind, and box build calls the
 * column `project_name`. Exactly one arm is non-null for a given id.
 */
export const projectNameOf = (projectId: AnyColumn) =>
  sql<string | null>`(select coalesce(
      (select ${sourcingProjects.name} from ${sourcingProjects} where ${sourcingProjects.id} = ${projectId}),
      (select ${assemblyProjects.name} from ${assemblyProjects} where ${assemblyProjects.id} = ${projectId}),
      (select ${fabProjects.name} from ${fabProjects} where ${fabProjects.id} = ${projectId}),
      (select ${boxbuildProjects.projectName} from ${boxbuildProjects} where ${boxbuildProjects.id} = ${projectId})
    ))`;

/*
 * An NCR flattened across the chain that gives its material an identity: report -> inspection ->
 * GRN line -> GRN -> inward line -> inward. Selected in one shape by the picker, the create call
 * and the note's own lines, so what a person picks is exactly what the note prints.
 *
 * The vendor is the RECEIPT's, not the NCR's free-text copy: the receipt carries the platform org
 * when there is one, and that is what decides which reports may share a carton.
 */
const ncrLineColumns = {
  ncrId: ncrs.id,
  ncrNumber: ncrs.ncrNumber,
  status: ncrs.status,
  disposition: ncrs.disposition,
  dispositionApprovedAt: ncrs.dispositionApprovedAt,
  vendorReturnNoteId: ncrs.vendorReturnNoteId,
  severity: ncrs.severity,
  defect: ncrs.description,
  materialKind: ncrs.materialKind,
  iqcTaskNumber: iqcTasks.taskNumber,
  quantity: iqcTasks.failedQty,
  mpn: sql<string | null>`coalesce(${inwardLines.mpn}, ${ncrs.mpn})`,
  manufacturer: inwardLines.manufacturer,
  lotNumber: grnLines.lotNumber,
  manufacturerLotCode: grnLines.manufacturerLotCode,
  dateCode: grnLines.dateCode,
  grnNumber: grns.grnNumber,
  inwardId: inwards.id,
  inwardNumber: inwards.inwardNumber,
  poNumber: inwards.poNumber,
  vendorOrgId: inwards.vendorOrgId,
  vendorName: sql<string>`coalesce(${vendorOrg.name}, ${inwards.vendorName}, ${ncrs.vendorName}, 'Vendor')`,
  projectId: inwards.projectId,
  projectName: projectNameOf(inwards.projectId),
};

export type NcrLineRow = {
  ncrId: string;
  ncrNumber: string;
  status: string;
  disposition: string | null;
  dispositionApprovedAt: Date | null;
  vendorReturnNoteId: string | null;
  severity: string;
  defect: string;
  materialKind: string;
  iqcTaskNumber: string;
  quantity: number;
  mpn: string | null;
  manufacturer: string | null;
  lotNumber: string | null;
  manufacturerLotCode: string | null;
  dateCode: string | null;
  grnNumber: string;
  inwardId: string;
  inwardNumber: string;
  poNumber: string | null;
  vendorOrgId: string | null;
  vendorName: string;
  projectId: string | null;
  projectName: string | null;
};

export type VendorReturnNoteSummaryRow = VendorReturnNoteRow & {
  projectName: string | null;
  lineCount: number;
  totalQuantity: number;
};

/** The dispositions and states a report must be in before its material can go on a note. */
const isReturnable = and(
  eq(ncrs.disposition, 'return_to_vendor'),
  inArray(ncrs.status, ['disposition_approved', 'closed']),
)!;

/*
 * Line count and quantity per note, read from the reports that point at it. A correlated
 * subquery rather than a join-and-group so the list keeps one row per note and its own paging.
 */
const lineCountOf = sql<number>`(
  select count(*)::int from ${ncrs} where ${ncrs.vendorReturnNoteId} = ${vendorReturnNotes.id}
)`;
const totalQuantityOf = sql<number>`(
  select coalesce(sum(${iqcTasks.failedQty}), 0)::int
    from ${ncrs}
    join ${iqcTasks} on ${iqcTasks.id} = ${ncrs.iqcTaskId}
   where ${ncrs.vendorReturnNoteId} = ${vendorReturnNotes.id}
)`;

/**
 * Vendor return note repository — the only code that reads or writes `vendor_return_notes`, and
 * the stamp on `ncrs` that makes a report a line of one.
 */
export const createVendorReturnNoteRepository = (db: DbClient) => {
  /** The report chain, joined once. Inner joins: a report with no inspection has no lot to send. */
  const ncrLines = () =>
    db.orm
      .select(ncrLineColumns)
      .from(ncrs)
      .innerJoin(iqcTasks, eq(iqcTasks.id, ncrs.iqcTaskId))
      .innerJoin(grnLines, eq(grnLines.id, iqcTasks.grnLineId))
      .innerJoin(grns, eq(grns.id, grnLines.grnId))
      .innerJoin(inwardLines, eq(inwardLines.id, grnLines.inwardLineId))
      .innerJoin(inwards, eq(inwards.id, inwardLines.inwardId))
      .leftJoin(vendorOrg, eq(vendorOrg.id, inwards.vendorOrgId));

  /** An org's own address: its registered one, else its default (or only) billing profile. */
  const findOrgAddress = async (orgId: string): Promise<StoredAddress | null> => {
    const [registered] = await db.orm
      .select()
      .from(addresses)
      .where(and(eq(addresses.orgId, orgId), eq(addresses.type, 'registered')))
      .limit(1);
    if (registered) return fromAddressRow(registered);
    const [billing] = await db.orm
      .select()
      .from(billingProfiles)
      .where(eq(billingProfiles.orgId, orgId))
      .orderBy(desc(billingProfiles.isDefault), billingProfiles.createdAt)
      .limit(1);
    return billing ? fromBillingProfile(billing) : null;
  };

  return {
    /**
     * The two addresses a note prints, read off the inward its reports came in on. Each falls
     * back from the most specific place to the org's own address; see the columns' comment.
     */
    resolveAddresses: async (
      orgId: string,
      inwardId: string,
    ): Promise<{ vendor: StoredAddress | null; sender: StoredAddress | null }> => {
      const [row] = await db.orm
        .select({
          vendorOrgId: inwards.vendorOrgId,
          shipFrom: shipments.shipFromSnapshot,
          warehouseAddress,
          plantAddress,
        })
        .from(inwards)
        .leftJoin(shipments, eq(shipments.id, inwards.shipmentId))
        .leftJoin(warehouses, eq(warehouses.id, inwards.warehouseId))
        .leftJoin(warehouseAddress, eq(warehouseAddress.id, warehouses.addressId))
        .leftJoin(plants, eq(plants.id, warehouses.plantId))
        .leftJoin(plantAddress, eq(plantAddress.id, plants.addressId))
        .where(and(eq(inwards.orgId, orgId), eq(inwards.id, inwardId)))
        .limit(1);
      if (!row) return { vendor: null, sender: null };

      const facility = row.warehouseAddress ?? row.plantAddress;
      const sender = facility ? fromAddressRow(facility) : await findOrgAddress(orgId);
      const vendor = isStoredAddress(row.shipFrom)
        ? row.shipFrom
        : row.vendorOrgId
          ? await findOrgAddress(row.vendorOrgId)
          : null;
      return { vendor, sender };
    },

    /**
     * Reports whose material may go on a new note: an approved return to the vendor, not on a
     * note already. Oldest decision first, since that carton has been waiting longest.
     * `inwardId` narrows it to one receipt, the only reports that may share a note.
     */
    listEligibleNcrs: async (
      orgId: string,
      query: Omit<ListEligibleNcrsQuery, 'ncrId'> & { inwardId?: string },
    ): Promise<{ items: NcrLineRow[]; total: number }> => {
      const conditions = [
        eq(ncrs.orgId, orgId),
        isReturnable,
        isNull(ncrs.vendorReturnNoteId),
        // A report whose inspection condemned no units has nothing to put in a box.
        sql`${iqcTasks.failedQty} > 0`,
      ];
      if (query.inwardId) conditions.push(eq(inwards.id, query.inwardId));
      if (query.search) {
        const pattern = `%${query.search.trim()}%`;
        conditions.push(
          or(
            ilike(ncrs.ncrNumber, pattern),
            ilike(ncrs.mpn, pattern),
            ilike(inwardLines.mpn, pattern),
            ilike(inwards.vendorName, pattern),
            ilike(vendorOrg.name, pattern),
            ilike(grnLines.lotNumber, pattern),
            ilike(grns.grnNumber, pattern),
          )!,
        );
      }
      const where = and(...conditions);

      const [items, [countRow]] = await Promise.all([
        ncrLines()
          .where(where)
          .orderBy(sql`${ncrs.dispositionApprovedAt} asc nulls last`, ncrs.ncrNumber)
          .limit(query.limit),
        db.orm
          .select({ count: sql<number>`count(*)::int` })
          .from(ncrs)
          .innerJoin(iqcTasks, eq(iqcTasks.id, ncrs.iqcTaskId))
          .innerJoin(grnLines, eq(grnLines.id, iqcTasks.grnLineId))
          .innerJoin(grns, eq(grns.id, grnLines.grnId))
          .innerJoin(inwardLines, eq(inwardLines.id, grnLines.inwardLineId))
          .innerJoin(inwards, eq(inwards.id, inwardLines.inwardId))
          .leftJoin(vendorOrg, eq(vendorOrg.id, inwards.vendorOrgId))
          .where(where),
      ]);
      return { items, total: countRow?.count ?? 0 };
    },

    /** The named reports in this org, in any state — the service decides what is returnable. */
    findNcrLines: async (orgId: string, ncrIds: string[]): Promise<NcrLineRow[]> =>
      ncrLines().where(and(eq(ncrs.orgId, orgId), inArray(ncrs.id, ncrIds))),

    /** The reports a note lists, in the order they were numbered. */
    findLinesForNote: async (orgId: string, noteId: string): Promise<NcrLineRow[]> =>
      ncrLines()
        .where(and(eq(ncrs.orgId, orgId), eq(ncrs.vendorReturnNoteId, noteId)))
        .orderBy(ncrs.ncrNumber),

    /**
     * Allocate the next `RTN-XX-000001`. Takes the transaction so a rollback releases the number
     * rather than leaving a hole in a series that is printed and handed to vendors.
     */
    allocateNoteNumber: async (orgId: string): Promise<string> =>
      allocateTaggedOrgCode(db, orgId, 'vendor_return_note', '', 'RTN'),

    insertNote: async (values: NewVendorReturnNoteRow): Promise<VendorReturnNoteRow> => {
      const [row] = await db.orm.insert(vendorReturnNotes).values(values).returning();
      return row!;
    },

    /**
     * Stamp the reports onto the note, CONDITIONALLY: only reports that are still returnable and
     * still on no note are written. Two people issuing notes for the same report at once both
     * pass the service's checks, but only one of these updates can match the row — the caller
     * compares the count and rolls back the loser, so a report can never end up on two notes.
     */
    attachNcrs: async (
      orgId: string,
      noteId: string,
      ncrIds: string[],
    ): Promise<string[]> => {
      const rows = await db.orm
        .update(ncrs)
        .set({ vendorReturnNoteId: noteId, updatedAt: new Date() })
        .where(
          and(
            eq(ncrs.orgId, orgId),
            inArray(ncrs.id, ncrIds),
            isReturnable,
            isNull(ncrs.vendorReturnNoteId),
          ),
        )
        .returning({ id: ncrs.id });
      return rows.map((row) => row.id);
    },

    findNote: async (
      orgId: string,
      noteId: string,
    ): Promise<(VendorReturnNoteSummaryRow & { orgName: string }) | null> => {
      const [row] = await db.orm
        .select({
          note: vendorReturnNotes,
          orgName: organizations.name,
          projectName: projectNameOf(vendorReturnNotes.projectId),
          lineCount: lineCountOf,
          totalQuantity: totalQuantityOf,
        })
        .from(vendorReturnNotes)
        .innerJoin(organizations, eq(organizations.id, vendorReturnNotes.orgId))
        .where(and(eq(vendorReturnNotes.orgId, orgId), eq(vendorReturnNotes.id, noteId)))
        .limit(1);
      if (!row) return null;
      return {
        ...row.note,
        orgName: row.orgName,
        projectName: row.projectName,
        lineCount: row.lineCount,
        totalQuantity: row.totalQuantity,
      };
    },

    listNotes: async (
      orgId: string,
      query: ListVendorReturnNotesQuery,
    ): Promise<{ items: VendorReturnNoteSummaryRow[]; total: number }> => {
      const conditions = [eq(vendorReturnNotes.orgId, orgId)];
      if (query.noteType) conditions.push(eq(vendorReturnNotes.noteType, query.noteType));
      if (query.search) {
        const pattern = `%${query.search.trim()}%`;
        // A note is also found by what is on it: a person holding an NCR or a part number asks
        // "which note did this go out on?".
        conditions.push(
          or(
            ilike(vendorReturnNotes.noteNumber, pattern),
            ilike(vendorReturnNotes.vendorName, pattern),
            sql`exists (
              select 1 from ${ncrs}
               where ${ncrs.vendorReturnNoteId} = ${vendorReturnNotes.id}
                 and (${ncrs.ncrNumber} ilike ${pattern} or ${ncrs.mpn} ilike ${pattern})
            )`,
          )!,
        );
      }
      const where = and(...conditions);

      const [rows, [countRow]] = await Promise.all([
        db.orm
          .select({
            note: vendorReturnNotes,
            projectName: projectNameOf(vendorReturnNotes.projectId),
            lineCount: lineCountOf,
            totalQuantity: totalQuantityOf,
          })
          .from(vendorReturnNotes)
          // Not for its columns. A query over ONE table prints every column bare ("id"), and the
          // correlated subqueries above join `ncrs` to `iqc_tasks`, where a bare "id" is
          // ambiguous. With a second table in the FROM, every column is table-qualified.
          .innerJoin(organizations, eq(organizations.id, vendorReturnNotes.orgId))
          .where(where)
          .orderBy(desc(vendorReturnNotes.createdAt))
          .limit(query.limit)
          .offset(query.offset),
        db.orm
          .select({ count: sql<number>`count(*)::int` })
          .from(vendorReturnNotes)
          .innerJoin(organizations, eq(organizations.id, vendorReturnNotes.orgId))
          .where(where),
      ]);

      return {
        items: rows.map((row) => ({
          ...row.note,
          projectName: row.projectName,
          lineCount: row.lineCount,
          totalQuantity: row.totalQuantity,
        })),
        total: countRow?.count ?? 0,
      };
    },
  };
};

export type VendorReturnNoteRepository = ReturnType<
  typeof createVendorReturnNoteRepository
>;
