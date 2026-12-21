import createError from 'http-errors';
import type { Logger } from 'pino';
import type { DbClient } from '../../db/client.js';
import type { RfqService } from '../rfq/rfq.service.js';
import type { BoxBuildProductionRepository } from './boxbuild.production.repository.js';
import type { BoxBuildQuotesRepository } from './boxbuild.quotes.repository.js';
import { resolveQuotingProject } from './boxbuild.quotes.service.js';
import {
  toProjectClosure,
  toTraceCarton,
  toTraceSummary,
  toTraceUnit,
} from './boxbuild.traceability.dto.js';
import {
  createBoxBuildTraceabilityRepository,
  type BoxBuildTraceabilityRepository,
  type TraceProfileView,
} from './boxbuild.traceability.repository.js';
import type {
  ProjectClosure,
  SaveClosureInput,
  SaveTraceCartonsInput,
  SaveTraceSetupInput,
  SaveTraceUnitsInput,
  TraceBatchResponse,
  TraceSetupResponse,
  TraceSummaryResponse,
  TraceUnitDetailResponse,
  TraceUnitListResponse,
  TraceUnitQuery,
} from './boxbuild.traceability.schema.js';

/** Who is acting on which project's trace. */
export interface TraceActor {
  vendorOrgId: string;
  projectId: string;
  membershipId: string;
}

/** Whose project the customer is reading. */
export interface TraceReader {
  customerOrgId: string;
  projectId: string;
}

const traceNotFound = () =>
  createError(404, 'This project has no traced build', {
    code: 'BOXBUILD_TRACE_NOT_FOUND',
  });

const unitNotFound = () =>
  createError(404, 'No unit with this IMEI in the traced build', {
    code: 'BOXBUILD_TRACE_UNIT_NOT_FOUND',
  });

/**
 * Box build traceability: the per-unit record of a build made — each unit's result at every
 * traced station, the serials married to it, the carton it was packed in and the invoice that
 * carton left on — and the project's closure as built outside the platform. Functions + DI.
 *
 * One vendor builds a project, so a project has one trace, owned by the vendor that set it up;
 * another vendor's writes are refused and its reads find nothing. Vendor entry points sit behind
 * the quote routes' gate (the RFQ share, `resolveQuotingProject`); the customer reads the trace of
 * its own project. Writes come in batches, each one transaction that locks the trace first, so a
 * batch and a change of the traced stations cannot interleave, and writes its
 * `boxbuild_record_events` row.
 */
export const createBoxBuildTraceabilityService = (deps: {
  db: DbClient;
  repo: BoxBuildTraceabilityRepository;
  projects: Pick<BoxBuildQuotesRepository, 'findProject'>;
  rfq: Pick<RfqService, 'resolveInvitedVendor'>;
  production: Pick<BoxBuildProductionRepository, 'listPhaseFacts'>;
  log: Logger;
}) => {
  const { db, repo, projects, rfq, production, log } = deps;

  const resolveProject = (actor: TraceActor) =>
    resolveQuotingProject({ rfq, repo: projects }, actor.projectId, actor.vendorOrgId);

  const assertCustomerProject = async (reader: TraceReader): Promise<void> => {
    const project = await projects.findProject(reader.customerOrgId, reader.projectId);
    if (!project) throw createError(404, 'Box build project not found');
  };

  /** The trace a write may change: it exists, and it is the caller's. Under the lock. */
  const lockOwnTrace = async (
    traces: BoxBuildTraceabilityRepository,
    actor: TraceActor,
  ) => {
    const profile = await traces.lockProfile(actor.projectId);
    if (!profile) {
      throw createError(409, 'Set up the traced stations before uploading', {
        code: 'BOXBUILD_TRACE_NOT_SET_UP',
      });
    }
    if (profile.vendorOrgId !== actor.vendorOrgId) throw otherVendor();
    return profile;
  };

  const otherVendor = () =>
    createError(409, 'Another vendor holds the traced build of this project', {
      code: 'BOXBUILD_TRACE_OTHER_VENDOR',
    });

  // ── Writes ────────────────────────────────────────────────────────

  /**
   * Set the stations the build is traced through, in line order. The first setup makes the
   * caller's org the trace's owner. A station units already hold results for cannot be dropped
   * (409 BOXBUILD_TRACE_STAGE_IN_USE), or those results would have no station to show under.
   */
  const saveSetup = async (
    actor: TraceActor,
    input: SaveTraceSetupInput,
  ): Promise<TraceSetupResponse> => {
    await resolveProject(actor);
    const saved = await db.transaction(async (tx) => {
      const traces = createBoxBuildTraceabilityRepository(tx);
      const current =
        (await traces.lockProfile(actor.projectId)) ??
        (await traces.insertProfile({
          projectId: actor.projectId,
          vendorOrgId: actor.vendorOrgId,
          stages: input.stages,
          updatedByMembershipId: actor.membershipId,
        })) ??
        // A concurrent first setup committed between the lock and the insert.
        (await traces.lockProfile(actor.projectId));
      if (!current) throw traceNotFound();
      if (current.vendorOrgId !== actor.vendorOrgId) throw otherVendor();

      const kept = new Set(input.stages.map((stage) => stage.key));
      const dropped = (await traces.listUsedStageKeys(actor.projectId)).filter(
        (key) => !kept.has(key),
      );
      if (dropped.length > 0) {
        throw createError(409, 'Units hold results for stations this setup drops', {
          code: 'BOXBUILD_TRACE_STAGE_IN_USE',
          details: { stages: dropped },
        });
      }
      const updated = await traces.updateProfile(current.id, {
        stages: input.stages,
        updatedByMembershipId: actor.membershipId,
        updatedAt: new Date(),
      });
      if (!updated) throw traceNotFound();
      await traces.insertEvent({
        projectId: actor.projectId,
        vendorOrgId: actor.vendorOrgId,
        kind: 'trace_setup_saved',
        details: { stages: input.stages.length },
        actorMembershipId: actor.membershipId,
      });
      return { stages: updated.stages, updatedAt: updated.updatedAt.toISOString() };
    });
    log.info(
      {
        projectId: actor.projectId,
        vendorOrgId: actor.vendorOrgId,
        stages: saved.stages.length,
      },
      'box build trace setup saved',
    );
    return saved;
  };

  /** Create or replace cartons by carton id. */
  const saveCartons = async (
    actor: TraceActor,
    input: SaveTraceCartonsInput,
  ): Promise<TraceBatchResponse> => {
    await resolveProject(actor);
    const result = await db.transaction(async (tx) => {
      const traces = createBoxBuildTraceabilityRepository(tx);
      await lockOwnTrace(traces, actor);
      const now = new Date();
      const { created } = await traces.upsertCartons(
        input.cartons.map((carton) => ({
          projectId: actor.projectId,
          vendorOrgId: actor.vendorOrgId,
          cartonId: carton.cartonId,
          packedAt: carton.packedAt ? new Date(carton.packedAt) : null,
          unitCount: carton.unitCount,
          standeePacks: carton.standeePacks,
          dispatchInvoice: carton.dispatchInvoice,
          dispatchedOn: carton.dispatchedOn,
          note: carton.note,
          createdAt: now,
          updatedAt: now,
        })),
      );
      const saved = input.cartons.length;
      await traces.insertEvent({
        projectId: actor.projectId,
        vendorOrgId: actor.vendorOrgId,
        kind: 'trace_cartons_saved',
        details: { saved, created },
        actorMembershipId: actor.membershipId,
      });
      return { saved, created, updated: saved - created };
    });
    log.info(
      { projectId: actor.projectId, vendorOrgId: actor.vendorOrgId, ...result },
      'box build trace cartons saved',
    );
    return result;
  };

  /**
   * Create or replace units by IMEI. Every stage a unit names must be one of the traced stations
   * (422 BOXBUILD_TRACE_UNKNOWN_STAGE with the unknown keys otherwise).
   */
  const saveUnits = async (
    actor: TraceActor,
    input: SaveTraceUnitsInput,
  ): Promise<TraceBatchResponse> => {
    await resolveProject(actor);
    const result = await db.transaction(async (tx) => {
      const traces = createBoxBuildTraceabilityRepository(tx);
      const profile = await lockOwnTrace(traces, actor);
      const traced = new Set(profile.stages.map((stage) => stage.key));
      const unknown = new Set(
        input.units.flatMap((unit) =>
          unit.stages.map((stage) => stage.key).filter((key) => !traced.has(key)),
        ),
      );
      if (unknown.size > 0) {
        throw createError(422, 'Units name stations the build is not traced through', {
          code: 'BOXBUILD_TRACE_UNKNOWN_STAGE',
          details: { stages: [...unknown] },
        });
      }
      const now = new Date();
      const { created } = await traces.upsertUnits(
        input.units.map((unit) => ({
          projectId: actor.projectId,
          vendorOrgId: actor.vendorOrgId,
          ...unit,
          createdAt: now,
          updatedAt: now,
        })),
      );
      const saved = input.units.length;
      await traces.insertEvent({
        projectId: actor.projectId,
        vendorOrgId: actor.vendorOrgId,
        kind: 'trace_units_saved',
        details: { saved, created },
        actorMembershipId: actor.membershipId,
      });
      return { saved, created, updated: saved - created };
    });
    log.info(
      { projectId: actor.projectId, vendorOrgId: actor.vendorOrgId, ...result },
      'box build trace units saved',
    );
    return result;
  };

  /**
   * Close the project as built and delivered outside the platform: its dashboard reads COMPLETED
   * from now on. Refused while the platform's own production flow holds the build (409
   * BOXBUILD_PRODUCTION_ON_PLATFORM) — that flow records its own end — and for a vendor other
   * than the one that closed it (409 BOXBUILD_CLOSURE_OTHER_VENDOR). Saving again corrects it.
   */
  const saveClosure = async (
    actor: TraceActor,
    input: SaveClosureInput,
  ): Promise<ProjectClosure> => {
    const project = await resolveProject(actor);
    const facts = (await production.listPhaseFacts(project.orgId, [project.id])).get(
      project.id,
    );
    if (facts && (facts.productionStarted || facts.unitCount > 0)) {
      throw createError(409, 'This project is being built through the production flow', {
        code: 'BOXBUILD_PRODUCTION_ON_PLATFORM',
      });
    }
    const closure = await db.transaction(async (tx) => {
      const traces = createBoxBuildTraceabilityRepository(tx);
      const current = await traces.lockClosure(actor.projectId);
      if (current && current.vendorOrgId !== actor.vendorOrgId) {
        throw createError(409, 'Another vendor closed this project', {
          code: 'BOXBUILD_CLOSURE_OTHER_VENDOR',
        });
      }
      await traces.upsertClosure({
        projectId: actor.projectId,
        vendorOrgId: actor.vendorOrgId,
        mode: input.mode,
        completedOn: input.completedOn,
        deliveredUnits: input.deliveredUnits,
        note: input.note,
        closedByMembershipId: actor.membershipId,
      });
      await traces.markProjectCompleted(actor.projectId);
      await traces.insertEvent({
        projectId: actor.projectId,
        vendorOrgId: actor.vendorOrgId,
        kind: 'closure_saved',
        details: {
          mode: input.mode,
          completedOn: input.completedOn,
          deliveredUnits: input.deliveredUnits,
        },
        actorMembershipId: actor.membershipId,
      });
      const view = await traces.findClosure(actor.projectId);
      if (!view) throw createError(404, 'Box build project not found');
      return toProjectClosure(view);
    });
    log.info(
      {
        projectId: actor.projectId,
        vendorOrgId: actor.vendorOrgId,
        mode: input.mode,
        deliveredUnits: input.deliveredUnits,
      },
      'box build project closed',
    );
    return closure;
  };

  // ── Reads ─────────────────────────────────────────────────────────

  const summaryOf = async (profile: TraceProfileView) => {
    const [statusRows, stageRows, cartons, dispatches] = await Promise.all([
      repo.countUnitsByStatus(profile.projectId),
      repo.countStageResults(profile.projectId),
      repo.countCartons(profile.projectId),
      repo.listDispatches(profile.projectId),
    ]);
    return toTraceSummary({ profile, statusRows, stageRows, cartons, dispatches });
  };

  const unitPage = async (
    projectId: string,
    query: TraceUnitQuery,
  ): Promise<TraceUnitListResponse> => {
    const { limit, offset, ...filter } = query;
    const [total, rows] = await Promise.all([
      repo.countUnits(projectId, filter),
      repo.listUnits(projectId, filter, { limit, offset }),
    ]);
    return { units: rows.map(toTraceUnit), pagination: { total, limit, offset } };
  };

  const unitDetail = async (
    projectId: string,
    imei: string,
  ): Promise<TraceUnitDetailResponse> => {
    const unit = await repo.findUnit(projectId, imei);
    if (!unit) throw unitNotFound();
    const carton = unit.cartonId
      ? await repo.findCarton(projectId, unit.cartonId)
      : undefined;
    return { unit: toTraceUnit(unit), carton: carton ? toTraceCarton(carton) : null };
  };

  /** The caller's own trace of the project; undefined when it has none. */
  const ownTrace = async (actor: TraceActor): Promise<TraceProfileView | undefined> => {
    await resolveProject(actor);
    const profile = await repo.findProfile(actor.projectId);
    return profile?.vendorOrgId === actor.vendorOrgId ? profile : undefined;
  };

  /** The caller's trace and closure of the project, each null when it has none. */
  const summaryForVendor = async (actor: TraceActor): Promise<TraceSummaryResponse> => {
    const profile = await ownTrace(actor);
    const closure = await repo.findClosure(actor.projectId);
    return {
      summary: profile ? await summaryOf(profile) : null,
      closure:
        closure && closure.vendorOrgId === actor.vendorOrgId
          ? toProjectClosure(closure)
          : null,
    };
  };

  const listUnitsForVendor = async (
    actor: TraceActor,
    query: TraceUnitQuery,
  ): Promise<TraceUnitListResponse> => {
    if (!(await ownTrace(actor))) throw traceNotFound();
    return unitPage(actor.projectId, query);
  };

  const getUnitForVendor = async (
    actor: TraceActor,
    imei: string,
  ): Promise<TraceUnitDetailResponse> => {
    if (!(await ownTrace(actor))) throw traceNotFound();
    return unitDetail(actor.projectId, imei);
  };

  /** The customer's read of its own project's trace and closure. */
  const summaryForCustomer = async (
    reader: TraceReader,
  ): Promise<TraceSummaryResponse> => {
    await assertCustomerProject(reader);
    const [profile, closure] = await Promise.all([
      repo.findProfile(reader.projectId),
      repo.findClosure(reader.projectId),
    ]);
    log.debug(
      { projectId: reader.projectId, traced: Boolean(profile), closed: Boolean(closure) },
      'box build trace summary read by the customer',
    );
    return {
      summary: profile ? await summaryOf(profile) : null,
      closure: closure ? toProjectClosure(closure) : null,
    };
  };

  const listUnitsForCustomer = async (
    reader: TraceReader,
    query: TraceUnitQuery,
  ): Promise<TraceUnitListResponse> => {
    await assertCustomerProject(reader);
    if (!(await repo.findProfile(reader.projectId))) throw traceNotFound();
    return unitPage(reader.projectId, query);
  };

  const getUnitForCustomer = async (
    reader: TraceReader,
    imei: string,
  ): Promise<TraceUnitDetailResponse> => {
    await assertCustomerProject(reader);
    return unitDetail(reader.projectId, imei);
  };

  return {
    saveSetup,
    saveCartons,
    saveUnits,
    saveClosure,
    summaryForVendor,
    listUnitsForVendor,
    getUnitForVendor,
    summaryForCustomer,
    listUnitsForCustomer,
    getUnitForCustomer,
  };
};

export type BoxBuildTraceabilityService = ReturnType<
  typeof createBoxBuildTraceabilityService
>;
