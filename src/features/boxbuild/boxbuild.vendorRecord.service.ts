import createError from 'http-errors';
import type { Logger } from 'pino';
import type { DbClient } from '../../db/client.js';
import type { BoxBuildVendorRecordKind } from '../../shared/constants/constants.js';
import type { RfqService } from '../rfq/rfq.service.js';
import type { BoxBuildQuotesRepository } from './boxbuild.quotes.repository.js';
import { resolveQuotingProject } from './boxbuild.quotes.service.js';
import { toVendorRecord } from './boxbuild.vendorRecord.dto.js';
import {
  createBoxBuildVendorRecordRepository,
  type BoxBuildVendorRecordRepository,
} from './boxbuild.vendorRecord.repository.js';
import type {
  SaveVendorRecordInput,
  VendorRecord,
  VendorRecordResponse,
} from './boxbuild.vendorRecord.schema.js';

/** Who is acting on which project's record. */
export interface VendorRecordActor {
  vendorOrgId: string;
  projectId: string;
  membershipId: string;
}

/** `revision` is the one stored now, null when there is no record of the kind yet. */
const staleRecord = (revision: number | null) =>
  createError(409, 'The record changed since it was loaded; reload it', {
    code: 'BOXBUILD_VENDOR_RECORD_STALE',
    details: { revision },
  });

const recordNotFound = () =>
  createError(404, 'Your organization has no record of this kind on this project', {
    code: 'BOXBUILD_VENDOR_RECORD_NOT_FOUND',
  });

/**
 * Box build vendor records: the sourcing journey and the document index a vendor keeps about a
 * build it made, one of each per (project, vendor org). Functions + DI.
 *
 * They hold supplier names, prices and customs papers, so there is no customer read: every entry
 * point is the vendor's, behind the quote routes' gate (the RFQ share, `resolveQuotingProject`),
 * and scoped by the caller's VENDOR org. A save replaces the document whole as revision + 1, in
 * one transaction that locks the row first and writes its `boxbuild_record_events` row.
 */
export const createBoxBuildVendorRecordService = (deps: {
  db: DbClient;
  repo: BoxBuildVendorRecordRepository;
  projects: Pick<BoxBuildQuotesRepository, 'findProject'>;
  rfq: Pick<RfqService, 'resolveInvitedVendor'>;
  log: Logger;
}) => {
  const { db, repo, projects, rfq, log } = deps;

  const resolveProject = (actor: VendorRecordActor) =>
    resolveQuotingProject({ rfq, repo: projects }, actor.projectId, actor.vendorOrgId);

  /** The org's record of `kind`; null before the first save. */
  const getForVendor = async (
    actor: VendorRecordActor,
    kind: BoxBuildVendorRecordKind,
  ): Promise<VendorRecordResponse> => {
    await resolveProject(actor);
    const view = await repo.findRecord(actor.projectId, actor.vendorOrgId, kind);
    return { record: view ? toVendorRecord(view) : null };
  };

  /**
   * Store the org's record of `kind` whole: create it at revision 1 or replace it as revision + 1.
   * With `expectedRevision`, only over that revision (409 BOXBUILD_VENDOR_RECORD_STALE with the
   * stored one in `details.revision`). `input.data` was validated against the kind on the route.
   */
  const saveForVendor = async (
    actor: VendorRecordActor,
    kind: BoxBuildVendorRecordKind,
    input: SaveVendorRecordInput,
  ): Promise<{ created: boolean; record: VendorRecord }> => {
    await resolveProject(actor);

    const saved = await db.transaction(async (tx) => {
      const records = createBoxBuildVendorRecordRepository(tx);
      const now = new Date();
      const written = async (created: boolean, revision: number) => {
        await records.insertEvent({
          projectId: actor.projectId,
          vendorOrgId: actor.vendorOrgId,
          kind: 'vendor_record_saved',
          details: { recordKind: kind, revision },
          actorMembershipId: actor.membershipId,
        });
        // Read on the transaction while the row is locked, so the revision is this write's.
        const view = await records.findRecord(actor.projectId, actor.vendorOrgId, kind);
        if (!view) throw recordNotFound();
        return { created, record: toVendorRecord(view) };
      };

      let current = await records.lockRecord(actor.projectId, actor.vendorOrgId, kind);
      if (!current) {
        if (input.expectedRevision !== undefined) throw staleRecord(null);
        const created = await records.insertRecord({
          projectId: actor.projectId,
          vendorOrgId: actor.vendorOrgId,
          kind,
          title: input.title,
          data: input.data,
          revision: 1,
          updatedByMembershipId: actor.membershipId,
          createdAt: now,
          updatedAt: now,
        });
        if (created) return written(true, created.revision);
        // A concurrent first save committed between the lock and the insert; this save names no
        // revision it expects, so it replaces that one.
        current = await records.lockRecord(actor.projectId, actor.vendorOrgId, kind);
        if (!current) throw staleRecord(null);
      }

      if (
        input.expectedRevision !== undefined &&
        input.expectedRevision !== current.revision
      ) {
        throw staleRecord(current.revision);
      }
      const updated = await records.saveRecord(current.id, {
        title: input.title,
        data: input.data,
        revision: current.revision + 1,
        updatedByMembershipId: actor.membershipId,
        updatedAt: now,
      });
      // The row is locked, so it cannot have gone; this only narrows the type.
      if (!updated) throw recordNotFound();
      return written(false, updated.revision);
    });

    log.info(
      {
        recordId: saved.record.id,
        projectId: actor.projectId,
        vendorOrgId: actor.vendorOrgId,
        kind,
        revision: saved.record.revision,
        created: saved.created,
      },
      'box build vendor record saved',
    );
    return saved;
  };

  return { getForVendor, saveForVendor };
};

export type BoxBuildVendorRecordService = ReturnType<
  typeof createBoxBuildVendorRecordService
>;
