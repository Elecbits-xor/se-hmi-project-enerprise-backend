import {
  BOX_BUILD_TRACE_UNIT_STATUSES,
  type BoxBuildTraceUnitStatus,
} from '../../shared/constants/constants.js';
import type {
  ClosureView,
  TraceCartonView,
  TraceDispatchRow,
  TraceProfileView,
  TraceStageCountRow,
  TraceUnitView,
} from './boxbuild.traceability.repository.js';
import type {
  ProjectClosure,
  TraceCarton,
  TraceStageCount,
  TraceSummary,
  TraceUnit,
  TraceUnitStatusCounts,
} from './boxbuild.traceability.schema.js';

/**
 * Pure row -> response mappers for box build traceability. The return types are the `z.infer<>`
 * DTOs, so a schema change fails to compile here until the mapper follows.
 */

export const toTraceUnit = (unit: TraceUnitView): TraceUnit => ({
  imei: unit.imei,
  chipId: unit.chipId,
  pcbId: unit.pcbId,
  batterySn: unit.batterySn,
  cableId: unit.cableId,
  cartonId: unit.cartonId,
  status: unit.status,
  statusNote: unit.statusNote,
  dispatchInvoice: unit.dispatchInvoice,
  dispatchedOn: unit.dispatchedOn,
  stages: unit.stages,
  updatedAt: unit.updatedAt.toISOString(),
});

export const toTraceCarton = (carton: TraceCartonView): TraceCarton => ({
  cartonId: carton.cartonId,
  packedAt: carton.packedAt ? carton.packedAt.toISOString() : null,
  unitCount: carton.unitCount,
  unitsRecorded: carton.unitsRecorded,
  standeePacks: carton.standeePacks,
  dispatchInvoice: carton.dispatchInvoice,
  dispatchedOn: carton.dispatchedOn,
  note: carton.note,
});

export const toProjectClosure = (closure: ClosureView): ProjectClosure => ({
  mode: closure.mode,
  completedOn: closure.completedOn,
  deliveredUnits: closure.deliveredUnits,
  note: closure.note,
  vendorOrg: { id: closure.vendorOrgId, name: closure.vendorOrgName },
  // The last save, which is the one `closedBy` names.
  closedAt: closure.updatedAt.toISOString(),
  // A member who left (membership set null) reads as nobody.
  closedBy: closure.closedByMembershipId ? { name: closure.closedByName } : null,
});

/** Every status present, zero where no unit holds it, so the page never guesses at a gap. */
const toStatusCounts = (
  rows: readonly { status: BoxBuildTraceUnitStatus; n: number }[],
): TraceUnitStatusCounts => {
  const counts = Object.fromEntries(
    BOX_BUILD_TRACE_UNIT_STATUSES.map((status) => [status, 0]),
  ) as TraceUnitStatusCounts;
  for (const row of rows) counts[row.status] += row.n;
  return counts;
};

/** One row per traced stage, in line order; results recorded for a stage no longer traced are
 *  left out, as the page has nowhere to put them. */
const toStageCounts = (
  profile: TraceProfileView,
  rows: readonly TraceStageCountRow[],
): TraceStageCount[] =>
  profile.stages.map((stage) => {
    const counts: TraceStageCount = {
      key: stage.key,
      pass: 0,
      fail: 0,
      done: 0,
      pending: 0,
      skipped: 0,
    };
    for (const row of rows) if (row.key === stage.key) counts[row.status] += row.n;
    return counts;
  });

export const toTraceSummary = (input: {
  profile: TraceProfileView;
  statusRows: readonly { status: BoxBuildTraceUnitStatus; n: number }[];
  stageRows: readonly TraceStageCountRow[];
  cartons: number;
  dispatches: readonly TraceDispatchRow[];
}): TraceSummary => {
  const byStatus = toStatusCounts(input.statusRows);
  return {
    vendorOrg: { id: input.profile.vendorOrgId, name: input.profile.vendorOrgName },
    stages: input.profile.stages,
    updatedAt: input.profile.updatedAt.toISOString(),
    totals: {
      units: Object.values(byStatus).reduce((sum, n) => sum + n, 0),
      cartons: input.cartons,
      byStatus,
    },
    stageCounts: toStageCounts(input.profile, input.stageRows),
    dispatches: input.dispatches.map((row) => ({ ...row })),
  };
};
