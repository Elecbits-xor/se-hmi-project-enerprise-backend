import {
  BOX_BUILD_BATCH_STAGES,
  BOX_BUILD_UNIT_STAGES,
  isBoxBuildRequirementsSubmitted,
  type BoxBuildBatchStage,
  type BoxBuildDashboardPhase,
  type BoxBuildReworkStage,
  type BoxBuildReworkStatus,
  type BoxBuildStationStatus,
  type BoxBuildUnitStage,
  type BoxBuildUnitStatus,
  type BoxBuildVerdict,
} from '../../shared/constants/constants.js';

/**
 * Box build production rules, with no I/O. Pure on purpose: the unit state machine and the
 * derivations the dashboard shows are the part of production most likely to be argued over,
 * and a rule that can be read in one place without a database is one that can be checked.
 *
 * The service calls these and writes what they decide; nothing here knows a table exists.
 */

export const isBatchStage = (stage: string): stage is BoxBuildBatchStage =>
  (BOX_BUILD_BATCH_STAGES as readonly string[]).includes(stage);

export const isUnitStage = (stage: string): stage is BoxBuildUnitStage =>
  (BOX_BUILD_UNIT_STAGES as readonly string[]).includes(stage);

const unitStageIndex = (stage: string): number =>
  (BOX_BUILD_UNIT_STAGES as readonly string[]).indexOf(stage);

/** Where a unit goes when it passes `stage`. Null past the last stage: the unit is done. */
export const nextUnitStage = (stage: BoxBuildUnitStage): BoxBuildUnitStage | null =>
  BOX_BUILD_UNIT_STAGES[unitStageIndex(stage) + 1] ?? null;

// ── Runs ────────────────────────────────────────────────────────────────────

export type UnitRefusal = 'BOXBUILD_UNIT_NOT_WORKABLE' | 'BOXBUILD_UNIT_WRONG_STAGE';

/**
 * Why a run cannot be recorded against this unit, or null when it can. Status first: a unit
 * in rework is refused as unworkable even at its own stage, because the ticket, not a new run,
 * is what moves it next.
 */
export const runRefusal = (
  unit: { status: string; currentStage: string },
  stage: BoxBuildUnitStage,
): UnitRefusal | null => {
  if (unit.status !== 'IN_PROGRESS') return 'BOXBUILD_UNIT_NOT_WORKABLE';
  if (unit.currentStage !== stage) return 'BOXBUILD_UNIT_WRONG_STAGE';
  return null;
};

export interface UnitPosition {
  currentStage: BoxBuildUnitStage;
  status: BoxBuildUnitStatus;
}

/**
 * What one run does. A PASS moves the unit one stage on, or finishes it at the last stage. A
 * FAIL holds it where it is, in rework, and names the ticket to open with it — POST_PRODUCTION
 * only when the fail was caught at packing, since everything before that is still the build.
 */
export const runOutcome = (
  stage: BoxBuildUnitStage,
  verdict: BoxBuildVerdict,
): {
  unit: UnitPosition;
  ticket: { station: BoxBuildUnitStage; stage: BoxBuildReworkStage } | null;
} => {
  if (verdict === 'FAIL') {
    return {
      unit: { currentStage: stage, status: 'IN_REWORK' },
      ticket: {
        station: stage,
        stage: stage === 'packagingAndLogistics' ? 'POST_PRODUCTION' : 'IN_PRODUCTION',
      },
    };
  }
  const next = nextUnitStage(stage);
  return {
    unit: next
      ? { currentStage: next, status: 'IN_PROGRESS' }
      : { currentStage: stage, status: 'COMPLETED' },
    ticket: null,
  };
};

// ── Rework tickets ──────────────────────────────────────────────────────────

export const isTicketClosed = (status: string): boolean =>
  status === 'RESOLVED' || status === 'SCRAPPED';

export const isTicketOpen = (status: string): boolean =>
  status === 'PENDING' || status === 'IN_REWORK';

/**
 * What a ticket status change does to its unit. Null `unit` leaves the unit alone — moving a
 * ticket into IN_REWORK is bookkeeping, the unit is already in rework.
 *
 * RESOLVED sends the unit back to testing rather than to the stage it failed at: whatever was
 * reworked, the retest is what proves it, and a unit that failed at packing has to be retested
 * before it is packed again.
 */
export const ticketOutcome = (
  next: BoxBuildReworkStatus,
): { unit: Partial<UnitPosition> | null; closes: boolean } => {
  switch (next) {
    case 'RESOLVED':
      return {
        unit: { currentStage: 'testingAndValidation', status: 'IN_PROGRESS' },
        closes: true,
      };
    case 'SCRAPPED':
      return { unit: { status: 'SCRAPPED' }, closes: true };
    case 'IN_REWORK':
    case 'PENDING':
      return { unit: null, closes: false };
  }
};

// ── Stations ────────────────────────────────────────────────────────────────

export interface StationUnit {
  id: string;
  currentStage: string;
  status: string;
  builtAt: Date;
}

export interface StationRun {
  unitId: string;
  stage: string;
  verdict: string;
  recordedAt: Date;
}

export interface StationTicket {
  station: string;
  status: string;
}

export interface UnitStationView {
  status: BoxBuildStationStatus;
  unitsInProgress: number;
  unitsPassed: number;
  unitsFailed: number;
  startedAt: Date | null;
  completedAt: Date | null;
}

const earliest = (dates: Date[]): Date | null =>
  dates.length === 0 ? null : new Date(Math.min(...dates.map((d) => d.getTime())));

const latest = (dates: Date[]): Date | null =>
  dates.length === 0 ? null : new Date(Math.max(...dates.map((d) => d.getTime())));

/**
 * One unit stage's counters and status, worked out from the unit rows every time. Never stored:
 * a counter kept beside the runs is a second copy of the runs, and the first one to drift is
 * the one the customer is shown.
 *
 * Status precedence is the contract's: an open ticket blocks the station whatever else is true;
 * then COMPLETED needs the whole batch registered and every live unit through; then any unit
 * having got this far is progress.
 */
export const unitStationView = (
  stage: BoxBuildUnitStage,
  input: {
    totalUnits: number;
    units: readonly StationUnit[];
    runs: readonly StationRun[];
    tickets: readonly StationTicket[];
  },
): UnitStationView => {
  const { totalUnits, units, runs, tickets } = input;
  const here = runs.filter((r) => r.stage === stage);
  const passedIds = new Set(
    here.filter((r) => r.verdict === 'PASS').map((r) => r.unitId),
  );
  const failedIds = new Set(
    here.filter((r) => r.verdict === 'FAIL').map((r) => r.unitId),
  );
  const ranHere = new Set(here.map((r) => r.unitId));

  const unitsInProgress = units.filter(
    (u) => u.currentStage === stage && u.status === 'IN_PROGRESS',
  ).length;

  const startedAt =
    stage === 'productAssembly'
      ? earliest(units.map((u) => u.builtAt))
      : earliest(here.map((r) => r.recordedAt));

  const live = units.filter((u) => u.status !== 'SCRAPPED');
  const isBlocked = tickets.some((t) => t.station === stage && isTicketOpen(t.status));
  const isComplete =
    units.length > 0 &&
    units.length === totalUnits &&
    live.every((u) => passedIds.has(u.id));
  const hasReached = units.some(
    (u) => ranHere.has(u.id) || unitStageIndex(u.currentStage) >= unitStageIndex(stage),
  );

  const status: BoxBuildStationStatus = isBlocked
    ? 'BLOCKED'
    : isComplete
      ? 'COMPLETED'
      : hasReached
        ? 'IN_PROGRESS'
        : 'NOT_STARTED';

  return {
    status,
    unitsInProgress,
    unitsPassed: passedIds.size,
    unitsFailed: failedIds.size,
    startedAt,
    completedAt:
      status === 'COMPLETED'
        ? latest(here.filter((r) => r.verdict === 'PASS').map((r) => r.recordedAt))
        : null,
  };
};

// ── Phase ───────────────────────────────────────────────────────────────────

export interface PhaseFacts {
  storedPhase: string;
  isOnHold: boolean;
  productionStarted: boolean;
  unitCount: number;
  // Units neither packed (COMPLETED) nor SCRAPPED.
  unitsOutstanding: number;
  quoteAccepted: boolean;
  forwardedCount: number;
  offerCount: number;
  // The vendor closed the project as built and delivered outside the production flow.
  executedOffline: boolean;
}

/** Every unit that isn't scrapped is packed, and there is at least one unit. */
export const isProductionComplete = (
  facts: Pick<PhaseFacts, 'unitCount' | 'unitsOutstanding'>,
): boolean => facts.unitCount > 0 && facts.unitsOutstanding === 0;

/**
 * The header's phase. The first rule that matches wins, in the contract's order; the hold is
 * checked separately so a caller putting a project on hold can record what it interrupted.
 */
export const deriveActivePhase = (facts: PhaseFacts): BoxBuildDashboardPhase => {
  if (facts.executedOffline || isProductionComplete(facts)) return 'COMPLETED';
  if (facts.productionStarted || facts.unitCount > 0) return 'IN_PRODUCTION';
  if (facts.quoteAccepted) return 'QUOTE_APPROVED';
  if (facts.forwardedCount > 0) return 'QUOTE_SENT';
  if (isBoxBuildRequirementsSubmitted(facts.storedPhase) && facts.offerCount > 0) {
    return 'QUOTE_GENERATION';
  }
  return isBoxBuildRequirementsSubmitted(facts.storedPhase)
    ? 'REQUIREMENTS_SUBMITTED'
    : 'PROJECT_CREATED';
};

export const deriveDashboardPhase = (facts: PhaseFacts): BoxBuildDashboardPhase =>
  facts.isOnHold ? 'ON_HOLD' : deriveActivePhase(facts);

/**
 * The stored phase after a production write. Only ever moves forward from submission: once
 * the first stage starts the project is IN_PRODUCTION, and it is COMPLETED only while the
 * units say so — registering another unit after the last one was packed reopens it.
 */
export const storedPhaseAfterWrite = (
  facts: Pick<PhaseFacts, 'unitCount' | 'unitsOutstanding'>,
): 'IN_PRODUCTION' | 'COMPLETED' =>
  isProductionComplete(facts) ? 'COMPLETED' : 'IN_PRODUCTION';

// ── Serials ─────────────────────────────────────────────────────────────────

const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * `count` serials `${prefix}-nnnn`, continuing from the highest number already used under the
 * same prefix — so a second batch registered later never reuses a number, even after a gap.
 */
export const generateSerials = (
  prefix: string,
  count: number,
  existing: readonly string[],
): string[] => {
  const pattern = new RegExp(`^${escapeRegExp(prefix)}-(\\d+)$`);
  const highest = existing.reduce((max, serial) => {
    const match = pattern.exec(serial);
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0);
  return Array.from(
    { length: count },
    (_, i) => `${prefix}-${String(highest + i + 1).padStart(4, '0')}`,
  );
};
