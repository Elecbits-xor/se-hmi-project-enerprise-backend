import { and, asc, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { UNIQUE_VIOLATION, pgErrorOf } from '../../db/errors.js';
import {
  boxbuildProduction,
  boxbuildProductionMedia,
  boxbuildProductionStages,
  boxbuildProjectClosures,
  boxbuildProjects,
  boxbuildQuoteOffers,
  boxbuildQuoteOrgSelections,
  boxbuildQuotes,
  boxbuildReworkTickets,
  boxbuildUnitRuns,
  boxbuildUnits,
  documents,
  orderInstallments,
  organizations,
  payments,
  type BoxBuildProductionMediaRow,
  type BoxBuildProductionRow,
  type BoxBuildProductionStageRow,
  type BoxBuildReworkTicketRow,
  type BoxBuildUnitRow,
  type BoxBuildUnitRunRow,
  type OrderInstallmentRow,
} from '../../db/schema/index.js';
import type { PhaseFacts } from './boxbuild.production.flow.js';

/**
 * Box build production data access — the only place its SQL lives. Functions + DI.
 *
 * Every read is scoped by the CUSTOMER org (`org_id` on every production table), whichever
 * side is asking: the vendor reaches a project through `resolveInvitedVendor`, which hands back
 * the customer org, and reads with that. So the two sides cannot see different rows.
 *
 * Writes run inside `db.transaction` from the service, against a repository built on the
 * transaction, and start with `lockProduction`: one row lock per project serialises every
 * production write, which is what makes the unit limit and the phase sync race-free without
 * any check depending on timing.
 */

export type BoxBuildMediaWithDocumentRow = BoxBuildProductionMediaRow & {
  fileName: string;
  fileKey: string;
};

export type BoxBuildInstallmentWithPaidAtRow = OrderInstallmentRow & {
  paidAt: Date | null;
};

/** What the service writes on a new or changed header. Absent keys are left alone. */
export type ProductionHeaderPatch = Partial<
  Pick<
    BoxBuildProductionRow,
    | 'priority'
    | 'targetDeliveryDate'
    | 'projectManagerName'
    | 'projectManagerRole'
    | 'isOnHold'
    | 'holdReason'
    | 'heldFromPhase'
    | 'startedAt'
    | 'completedAt'
  >
>;

export type ReworkTicketPatch = Partial<
  Pick<
    BoxBuildReworkTicketRow,
    | 'defectCategory'
    | 'severity'
    | 'issueDescription'
    | 'rootCause'
    | 'reworkAction'
    | 'technician'
    | 'status'
    | 'resolvedAt'
  >
>;

/**
 * True when a unit registration collided with a serial already used on the project. The
 * service checks the list it read first; this is what the check cannot see — a serial
 * registered by a write that committed between that read and this insert.
 */
export const isSerialClash = (err: unknown): boolean => {
  const pgError = pgErrorOf(err);
  return (
    pgError?.code === UNIQUE_VIOLATION &&
    pgError.constraint === 'uq_boxbuild_units_project_serial'
  );
};

export const createBoxBuildProductionRepository = (db: DbClient) => ({
  findOrgName: async (orgId: string): Promise<string | undefined> => {
    const rows = await db.orm
      .select({ name: organizations.name })
      .from(organizations)
      .where(eq(organizations.id, orgId))
      .limit(1);
    return rows[0]?.name;
  },

  findProduction: async (
    orgId: string,
    projectId: string,
  ): Promise<BoxBuildProductionRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(boxbuildProduction)
      .where(
        and(
          eq(boxbuildProduction.projectId, projectId),
          eq(boxbuildProduction.orgId, orgId),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /**
   * The project's production header, created if absent, and LOCKED for the rest of the
   * transaction. Insert-then-select rather than select-then-insert: two first writes arriving
   * together both try the insert, one wins the unique constraint, and both then lock the same
   * row — neither can see "no row" after the other made one.
   */
  /**
   * The project's phase lock, held to the end of the transaction. A production write and an
   * offline closure both take it, so neither can land between the other's check and its write:
   * a closure never slips in beside a production start, nor a start beside a closure.
   */
  lockProjectPhase: async (projectId: string): Promise<void> => {
    // Raw SQL on purpose: an advisory lock is a function call the query builder cannot express.
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `boxbuild-phase:${projectId}`,
    ]);
  },

  lockProduction: async (values: {
    orgId: string;
    projectId: string;
    vendorOrgId: string;
  }): Promise<BoxBuildProductionRow> => {
    await db.orm
      .insert(boxbuildProduction)
      .values(values)
      .onConflictDoNothing({ target: boxbuildProduction.projectId });
    const [row] = await db.orm
      .select()
      .from(boxbuildProduction)
      .where(
        and(
          eq(boxbuildProduction.projectId, values.projectId),
          eq(boxbuildProduction.orgId, values.orgId),
        ),
      )
      .for('update');
    return row;
  },

  updateProduction: async (id: string, patch: ProductionHeaderPatch): Promise<void> => {
    await db.orm
      .update(boxbuildProduction)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(boxbuildProduction.id, id));
  },

  /** The stored project phase. Only production writes call this; submit has its own path. */
  setProjectPhase: async (
    orgId: string,
    projectId: string,
    phase: string,
  ): Promise<void> => {
    await db.orm
      .update(boxbuildProjects)
      .set({ phase, updatedAt: new Date() })
      .where(and(eq(boxbuildProjects.id, projectId), eq(boxbuildProjects.orgId, orgId)));
  },

  listStages: async (
    orgId: string,
    projectId: string,
  ): Promise<BoxBuildProductionStageRow[]> =>
    db.orm
      .select()
      .from(boxbuildProductionStages)
      .where(
        and(
          eq(boxbuildProductionStages.projectId, projectId),
          eq(boxbuildProductionStages.orgId, orgId),
        ),
      ),

  findStage: async (
    orgId: string,
    projectId: string,
    stage: string,
  ): Promise<BoxBuildProductionStageRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(boxbuildProductionStages)
      .where(
        and(
          eq(boxbuildProductionStages.projectId, projectId),
          eq(boxbuildProductionStages.orgId, orgId),
          eq(boxbuildProductionStages.stage, stage),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /** Start a batch stage. Restarting a stage already under way keeps its first start time. */
  startStage: async (values: {
    orgId: string;
    projectId: string;
    stage: string;
    note: string | null;
    at: Date;
  }): Promise<void> => {
    await db.orm
      .insert(boxbuildProductionStages)
      .values({
        orgId: values.orgId,
        projectId: values.projectId,
        stage: values.stage,
        status: 'IN_PROGRESS',
        startedAt: values.at,
        note: values.note,
      })
      .onConflictDoUpdate({
        target: [boxbuildProductionStages.projectId, boxbuildProductionStages.stage],
        set: {
          status: 'IN_PROGRESS',
          startedAt: sql`coalesce(${boxbuildProductionStages.startedAt}, ${values.at})`,
          completedAt: null,
          note: sql`coalesce(${values.note}, ${boxbuildProductionStages.note})`,
          updatedAt: values.at,
        },
      });
  },

  /**
   * Set a batch stage's status outright. `startedAt` survives every status but NOT_STARTED, so a
   * stage reopened or blocked keeps its first start; `completedAt` belongs to COMPLETED alone.
   */
  setStageStatus: async (values: {
    orgId: string;
    projectId: string;
    stage: string;
    status: string;
    note: string | null;
    at: Date;
  }): Promise<void> => {
    const isNotStarted = values.status === 'NOT_STARTED';
    const completedAt = values.status === 'COMPLETED' ? values.at : null;
    await db.orm
      .insert(boxbuildProductionStages)
      .values({
        orgId: values.orgId,
        projectId: values.projectId,
        stage: values.stage,
        status: values.status,
        startedAt: isNotStarted ? null : values.at,
        completedAt,
        note: values.note,
      })
      .onConflictDoUpdate({
        target: [boxbuildProductionStages.projectId, boxbuildProductionStages.stage],
        set: {
          status: values.status,
          startedAt: isNotStarted
            ? null
            : sql`coalesce(${boxbuildProductionStages.startedAt}, ${values.at})`,
          completedAt,
          note: sql`coalesce(${values.note}, ${boxbuildProductionStages.note})`,
          updatedAt: values.at,
        },
      });
  },

  completeStage: async (id: string, note: string | null, at: Date): Promise<void> => {
    await db.orm
      .update(boxbuildProductionStages)
      .set({
        status: 'COMPLETED',
        completedAt: at,
        note: sql`coalesce(${note}, ${boxbuildProductionStages.note})`,
        updatedAt: at,
      })
      .where(eq(boxbuildProductionStages.id, id));
  },

  listUnits: async (orgId: string, projectId: string): Promise<BoxBuildUnitRow[]> =>
    db.orm
      .select()
      .from(boxbuildUnits)
      .where(and(eq(boxbuildUnits.projectId, projectId), eq(boxbuildUnits.orgId, orgId)))
      .orderBy(asc(boxbuildUnits.builtAt), asc(boxbuildUnits.serialNumber)),

  findUnit: async (
    orgId: string,
    projectId: string,
    unitId: string,
  ): Promise<BoxBuildUnitRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(boxbuildUnits)
      .where(
        and(
          eq(boxbuildUnits.id, unitId),
          eq(boxbuildUnits.projectId, projectId),
          eq(boxbuildUnits.orgId, orgId),
        ),
      )
      .limit(1);
    return rows[0];
  },

  insertUnits: async (values: {
    orgId: string;
    projectId: string;
    serialNumbers: string[];
    at: Date;
  }): Promise<void> => {
    await db.orm.insert(boxbuildUnits).values(
      values.serialNumbers.map((serialNumber) => ({
        orgId: values.orgId,
        projectId: values.projectId,
        serialNumber,
        builtAt: values.at,
      })),
    );
  },

  updateUnit: async (
    id: string,
    patch: Partial<Pick<BoxBuildUnitRow, 'currentStage' | 'status'>>,
  ): Promise<void> => {
    await db.orm
      .update(boxbuildUnits)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(boxbuildUnits.id, id));
  },

  listRuns: async (orgId: string, projectId: string): Promise<BoxBuildUnitRunRow[]> =>
    db.orm
      .select()
      .from(boxbuildUnitRuns)
      .where(
        and(eq(boxbuildUnitRuns.projectId, projectId), eq(boxbuildUnitRuns.orgId, orgId)),
      )
      .orderBy(asc(boxbuildUnitRuns.recordedAt), asc(boxbuildUnitRuns.id)),

  insertRun: async (values: {
    unitId: string;
    orgId: string;
    projectId: string;
    stage: string;
    verdict: string;
    measurements: unknown;
    note: string | null;
    membershipId: string;
    at: Date;
  }): Promise<void> => {
    await db.orm.insert(boxbuildUnitRuns).values({
      unitId: values.unitId,
      orgId: values.orgId,
      projectId: values.projectId,
      stage: values.stage,
      verdict: values.verdict,
      measurements: values.measurements,
      note: values.note,
      recordedByMembershipId: values.membershipId,
      recordedAt: values.at,
    });
  },

  listTickets: async (
    orgId: string,
    projectId: string,
  ): Promise<BoxBuildReworkTicketRow[]> =>
    db.orm
      .select()
      .from(boxbuildReworkTickets)
      .where(
        and(
          eq(boxbuildReworkTickets.projectId, projectId),
          eq(boxbuildReworkTickets.orgId, orgId),
        ),
      ),

  findTicket: async (
    orgId: string,
    projectId: string,
    ticketId: string,
  ): Promise<BoxBuildReworkTicketRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(boxbuildReworkTickets)
      .where(
        and(
          eq(boxbuildReworkTickets.id, ticketId),
          eq(boxbuildReworkTickets.projectId, projectId),
          eq(boxbuildReworkTickets.orgId, orgId),
        ),
      )
      .limit(1);
    return rows[0];
  },

  insertTicket: async (values: {
    unitId: string;
    orgId: string;
    projectId: string;
    station: string;
    stage: string;
    defectCategory: string;
    severity: string;
    issueDescription: string;
    at: Date;
  }): Promise<void> => {
    await db.orm.insert(boxbuildReworkTickets).values({
      unitId: values.unitId,
      orgId: values.orgId,
      projectId: values.projectId,
      station: values.station,
      stage: values.stage,
      defectCategory: values.defectCategory,
      severity: values.severity,
      issueDescription: values.issueDescription,
      loggedAt: values.at,
    });
  },

  updateTicket: async (id: string, patch: ReworkTicketPatch): Promise<void> => {
    await db.orm
      .update(boxbuildReworkTickets)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(boxbuildReworkTickets.id, id));
  },

  /** Media with the file name and S3 key of its document, newest first. */
  listMedia: async (
    orgId: string,
    projectId: string,
  ): Promise<BoxBuildMediaWithDocumentRow[]> => {
    const rows = await db.orm
      .select({
        media: boxbuildProductionMedia,
        fileName: documents.filename,
        fileKey: documents.filekey,
      })
      .from(boxbuildProductionMedia)
      .innerJoin(documents, eq(documents.id, boxbuildProductionMedia.documentId))
      .where(
        and(
          eq(boxbuildProductionMedia.projectId, projectId),
          eq(boxbuildProductionMedia.orgId, orgId),
        ),
      )
      .orderBy(
        desc(boxbuildProductionMedia.capturedAt),
        desc(boxbuildProductionMedia.id),
      );
    return rows.map((r) => ({ ...r.media, fileName: r.fileName, fileKey: r.fileKey }));
  },

  findMedia: async (
    orgId: string,
    projectId: string,
    mediaId: string,
  ): Promise<BoxBuildProductionMediaRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(boxbuildProductionMedia)
      .where(
        and(
          eq(boxbuildProductionMedia.id, mediaId),
          eq(boxbuildProductionMedia.projectId, projectId),
          eq(boxbuildProductionMedia.orgId, orgId),
        ),
      )
      .limit(1);
    return rows[0];
  },

  insertMedia: async (values: {
    orgId: string;
    projectId: string;
    stage: string;
    reworkTicketId: string | null;
    documentId: string;
    kind: string;
    caption: string;
    membershipId: string;
  }): Promise<void> => {
    await db.orm.insert(boxbuildProductionMedia).values({
      orgId: values.orgId,
      projectId: values.projectId,
      stage: values.stage,
      reworkTicketId: values.reworkTicketId,
      documentId: values.documentId,
      kind: values.kind,
      caption: values.caption,
      uploadedByMembershipId: values.membershipId,
    });
  },

  deleteMedia: async (id: string): Promise<void> => {
    await db.orm
      .delete(boxbuildProductionMedia)
      .where(eq(boxbuildProductionMedia.id, id));
  },

  /**
   * A document the VENDOR uploaded as production media. All three predicates, not just the
   * org: a vendor's KYC paperwork is its own document too, and must not be attachable to a
   * customer's project by guessing its id.
   */
  findVendorMediaDocument: async (
    vendorOrgId: string,
    documentId: string,
  ): Promise<{ id: string } | undefined> => {
    const rows = await db.orm
      .select({ id: documents.id })
      .from(documents)
      .where(
        and(
          eq(documents.id, documentId),
          eq(documents.orgId, vendorOrgId),
          eq(documents.portalType, 'vendor'),
          // By the tree its key sits in, which the upload pipeline writes from the type.
          sql`starts_with(${documents.filekey}, 'boxbuild-production-media/')`,
        ),
      )
      .limit(1);
    return rows[0];
  },

  /** The accept time of the project's quote. The sheet has no dedicated column, so its last
   *  write stands in: accepting is the last thing that happens to a sheet. */
  findQuoteAcceptedAt: async (orgId: string, projectId: string): Promise<Date | null> => {
    const rows = await db.orm
      .select({ updatedAt: boxbuildQuotes.updatedAt })
      .from(boxbuildQuotes)
      .where(
        and(
          eq(boxbuildQuotes.projectId, projectId),
          eq(boxbuildQuotes.orgId, orgId),
          isNotNull(boxbuildQuotes.acceptedOrgSelectionId),
        ),
      )
      .limit(1);
    return rows[0]?.updatedAt ?? null;
  },

  /** An order's installments with the capture time of the payment that settled each one. */
  listInstallmentsWithPaidAt: async (
    orderId: string,
  ): Promise<BoxBuildInstallmentWithPaidAtRow[]> => {
    const rows = await db.orm
      .select({ installment: orderInstallments, paidAt: payments.capturedAt })
      .from(orderInstallments)
      .leftJoin(payments, eq(payments.id, orderInstallments.settledPaymentId))
      .where(eq(orderInstallments.orderId, orderId))
      .orderBy(asc(orderInstallments.sequence));
    return rows.map((r) => ({ ...r.installment, paidAt: r.paidAt }));
  },

  /**
   * Everything `deriveDashboardPhase` needs, for many projects in ONE query — the projects list
   * asks for a page of them at once. Correlated counts rather than joins: each fact is on a
   * different child table, and joining them all would multiply the rows before counting.
   */
  listPhaseFacts: async (
    orgId: string,
    projectIds: readonly string[],
  ): Promise<Map<string, PhaseFacts>> => {
    if (projectIds.length === 0) return new Map();
    const rows = await db.orm
      .select({
        projectId: boxbuildProjects.id,
        storedPhase: boxbuildProjects.phase,
        isOnHold: sql<boolean>`coalesce(${boxbuildProduction.isOnHold}, false)`,
        productionStarted: sql<boolean>`${boxbuildProduction.startedAt} is not null`,
        unitCount: sql<number>`(select count(*)::int from ${boxbuildUnits} where ${boxbuildUnits.projectId} = ${boxbuildProjects.id})`,
        unitsOutstanding: sql<number>`(select count(*)::int from ${boxbuildUnits} where ${boxbuildUnits.projectId} = ${boxbuildProjects.id} and ${boxbuildUnits.status} not in ('COMPLETED', 'SCRAPPED'))`,
        quoteAccepted: sql<boolean>`exists (select 1 from ${boxbuildQuotes} where ${boxbuildQuotes.projectId} = ${boxbuildProjects.id} and ${boxbuildQuotes.acceptedOrgSelectionId} is not null)`,
        forwardedCount: sql<number>`(select count(*)::int from ${boxbuildQuoteOrgSelections} where ${boxbuildQuoteOrgSelections.projectId} = ${boxbuildProjects.id} and ${boxbuildQuoteOrgSelections.selectedOfferId} is not null)`,
        offerCount: sql<number>`(select count(*)::int from ${boxbuildQuoteOffers} where ${boxbuildQuoteOffers.projectId} = ${boxbuildProjects.id})`,
        executedOffline: sql<boolean>`exists (select 1 from ${boxbuildProjectClosures} where ${boxbuildProjectClosures.projectId} = ${boxbuildProjects.id})`,
      })
      .from(boxbuildProjects)
      .leftJoin(boxbuildProduction, eq(boxbuildProduction.projectId, boxbuildProjects.id))
      .where(
        and(
          eq(boxbuildProjects.orgId, orgId),
          inArray(boxbuildProjects.id, [...projectIds]),
        ),
      );
    return new Map(rows.map(({ projectId, ...facts }) => [projectId, facts]));
  },
});

export type BoxBuildProductionRepository = ReturnType<
  typeof createBoxBuildProductionRepository
>;
