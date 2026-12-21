import type {
  BoxBuildProductionRow,
  BoxBuildProductionStageRow,
  BoxBuildQuoteLineRow,
  BoxBuildQuoteOfferRow,
  BoxBuildReworkTicketRow,
  BoxBuildUnitRow,
  BoxBuildUnitRunRow,
} from '../../db/schema/index.js';
import {
  BOX_BUILD_REWORK_SEVERITIES,
  type BoxBuildDashboardPhase,
  type BoxBuildLineKind,
} from '../../shared/constants/constants.js';
import { toDecimal } from '../../shared/helpers/money.js';
import { sectionScope, type BoxBuildSectionKey } from './boxbuild-sections/index.js';
import type { UnitStationView } from './boxbuild.production.flow.js';
import type {
  BoxBuildInstallmentWithPaidAtRow,
  BoxBuildMediaWithDocumentRow,
} from './boxbuild.production.repository.js';
import type {
  BoxBuildDashboard,
  BoxBuildMeasurement,
  BoxBuildStation,
} from './boxbuild.production.schema.js';
import type { BoxBuildProjectRow } from './boxbuild.repository.js';

/**
 * Row -> response DTO mappers for box build production. Pure: the service fetches and decides,
 * these only reshape. Each return type is the Zod-inferred DTO, so the dashboard cannot drift
 * from its documented shape without failing to compile here.
 *
 * Text columns holding a value set (stage, status, verdict…) are asserted back to the enum, as
 * in boxbuild.dto.ts: the sets are enforced by Zod and the flow on write, not by a pg enum.
 */

type Dashboard = BoxBuildDashboard;
type DashboardProject = Dashboard['project'];
type DashboardUnit = Dashboard['units'][number];
type DashboardRework = Dashboard['rework'][number];
type DashboardMedia = Dashboard['media'][number];
type DashboardQuote = NonNullable<Dashboard['quote']>;
type DashboardMilestone = Dashboard['milestones'][number];

const iso = (date: Date | null): string | null => date?.toISOString() ?? null;

/** The customer-facing name of each quote line, which is also its station's name. */
const LINE_LABELS: Record<BoxBuildLineKind, string> = {
  component_procurement: 'Component procurement',
  pcb_fabrication: 'PCB fabrication',
  pcb_assembly: 'PCB assembly',
  firmware_programming: 'Firmware programming',
  enclosure_manufacturing: 'Enclosure manufacturing',
  product_assembly: 'Product assembly',
  testing_validation: 'Testing & validation',
  packaging_logistics: 'Packaging & logistics',
};

/** Each quote line prices one section. The mapping is fixed: a line kind IS a station. */
const LINE_SECTIONS: Record<BoxBuildLineKind, BoxBuildSectionKey> = {
  component_procurement: 'componentProcurement',
  pcb_fabrication: 'pcbFabrication',
  pcb_assembly: 'pcbAssembly',
  firmware_programming: 'firmware',
  enclosure_manufacturing: 'enclosure',
  product_assembly: 'productAssembly',
  testing_validation: 'testingAndValidation',
  packaging_logistics: 'packagingAndLogistics',
};

// ── Project ─────────────────────────────────────────────────────────────────

interface ProjectProduction {
  targetCost?: { amount: number; currency: string };
}

export const toDashboardProject = (input: {
  project: BoxBuildProjectRow;
  production: BoxBuildProductionRow | undefined;
  dashboardPhase: BoxBuildDashboardPhase;
  vendorOrg: { id: string; name: string } | null;
  acceptedCurrency: string | null;
  // Closed as built outside the platform, which locks the project as a started build does.
  executedOffline: boolean;
}): DashboardProject => {
  const {
    project,
    production,
    dashboardPhase,
    vendorOrg,
    acceptedCurrency,
    executedOffline,
  } = input;
  const targetCost = (project.production as ProjectProduction).targetCost;
  const isOnHold = dashboardPhase === 'ON_HOLD';
  return {
    projectId: project.id,
    projectName: project.projectName,
    industry: project.industry,
    boardsCount: project.boardsCount,
    totalUnits: project.totalUnits,
    currency: targetCost?.currency ?? acceptedCurrency ?? 'INR',
    // Two places, not toFixed on the float alone: the target was validated as a positive
    // number, and the wire carries every amount as a 2dp decimal string.
    targetCostPerUnit: targetCost ? targetCost.amount.toFixed(2) : null,
    estimatedTimeline: project.estimatedTimeline,
    createdAt: project.createdAt.toISOString(),
    requirementsSubmittedAt: iso(project.requirementsSubmittedAt),
    dashboardPhase,
    heldFromPhase: isOnHold
      ? ((production?.heldFromPhase ?? null) as DashboardProject['heldFromPhase'])
      : null,
    holdReason: isOnHold ? (production?.holdReason ?? null) : null,
    priority: (production?.priority ?? null) as DashboardProject['priority'],
    targetDeliveryDate: production?.targetDeliveryDate ?? null,
    projectManager:
      production?.projectManagerName && production.projectManagerRole
        ? { name: production.projectManagerName, role: production.projectManagerRole }
        : null,
    productionStartedAt: iso(production?.startedAt ?? null),
    productionCompletedAt: iso(production?.completedAt ?? null),
    isProductionLocked: Boolean(production?.startedAt) || executedOffline,
    vendorOrg,
  };
};

// ── Stations ────────────────────────────────────────────────────────────────

/** What a station shows of its effective section spec: only fields every section has. */
export interface StationSpecSource {
  handledBy: string;
  version: number;
}

const HANDLED_BY_LABELS: Record<string, string> = {
  elecbits: 'Elecbits',
  customer: 'Customer',
  hybrid: 'Hybrid',
};

const stationSpecs = (
  key: BoxBuildSectionKey,
  rows: readonly StationSpecSource[],
): BoxBuildStation['specs'] => {
  if (rows.length === 0) return [];
  const handledBy = [
    ...new Set(rows.map((r) => HANDLED_BY_LABELS[r.handledBy] ?? r.handledBy)),
  ];
  const specs: BoxBuildStation['specs'] = [
    { label: 'Handled by', value: handledBy.join(' / ') },
    { label: 'Spec version', value: `v${Math.max(...rows.map((r) => r.version))}` },
  ];
  if (sectionScope(key) === 'board')
    specs.push({ label: 'Boards', value: String(rows.length) });
  return specs;
};

/** Customer-supplied only when there is a spec and every row of it is the customer's — for a
 *  per-board section, every board. No spec at all means nobody has said, which is not "supplied". */
export const isSuppliedByCustomer = (rows: readonly StationSpecSource[]): boolean =>
  rows.length > 0 && rows.every((r) => r.handledBy === 'customer');

export const toBatchStation = (input: {
  key: BoxBuildSectionKey;
  row: BoxBuildProductionStageRow | undefined;
  specs: readonly StationSpecSource[];
  totalUnits: number;
}): BoxBuildStation => ({
  key: input.key,
  kind: 'batch',
  status: (input.row?.status ?? 'NOT_STARTED') as BoxBuildStation['status'],
  isSuppliedByCustomer: isSuppliedByCustomer(input.specs),
  totalUnits: input.totalUnits,
  unitsInProgress: 0,
  unitsPassed: 0,
  unitsFailed: 0,
  startedAt: iso(input.row?.startedAt ?? null),
  completedAt: iso(input.row?.completedAt ?? null),
  note: input.row?.note ?? null,
  specs: stationSpecs(input.key, input.specs),
});

export const toUnitStation = (input: {
  key: BoxBuildSectionKey;
  view: UnitStationView;
  note: string | null;
  specs: readonly StationSpecSource[];
  totalUnits: number;
}): BoxBuildStation => ({
  key: input.key,
  kind: 'unit',
  status: input.view.status,
  isSuppliedByCustomer: isSuppliedByCustomer(input.specs),
  totalUnits: input.totalUnits,
  unitsInProgress: input.view.unitsInProgress,
  unitsPassed: input.view.unitsPassed,
  unitsFailed: input.view.unitsFailed,
  startedAt: iso(input.view.startedAt),
  completedAt: iso(input.view.completedAt),
  note: input.note,
  specs: stationSpecs(input.key, input.specs),
});

// ── Units, rework, media ────────────────────────────────────────────────────

/** `runs` are this unit's, oldest first — the repository's order. */
export const toDashboardUnit = (
  unit: BoxBuildUnitRow,
  runs: readonly BoxBuildUnitRunRow[],
): DashboardUnit => ({
  id: unit.id,
  serialNumber: unit.serialNumber,
  currentStage: unit.currentStage as DashboardUnit['currentStage'],
  status: unit.status as DashboardUnit['status'],
  builtAt: unit.builtAt.toISOString(),
  verdict: (runs.at(-1)?.verdict ?? null) as DashboardUnit['verdict'],
  runs: runs.map((run) => ({
    id: run.id,
    station: run.stage as DashboardUnit['runs'][number]['station'],
    verdict: run.verdict as DashboardUnit['runs'][number]['verdict'],
    testedAt: run.recordedAt.toISOString(),
    note: run.note,
    measurements: run.measurements as BoxBuildMeasurement[],
  })),
});

export const toDashboardRework = (
  ticket: BoxBuildReworkTicketRow,
  serialNumber: string,
  attachments: DashboardRework['attachments'],
): DashboardRework => ({
  id: ticket.id,
  unitId: ticket.unitId,
  serialNumber,
  station: ticket.station as DashboardRework['station'],
  stage: ticket.stage as DashboardRework['stage'],
  defectCategory: ticket.defectCategory,
  severity: ticket.severity as DashboardRework['severity'],
  status: ticket.status as DashboardRework['status'],
  issueDescription: ticket.issueDescription,
  rootCause: ticket.rootCause,
  reworkAction: ticket.reworkAction,
  technician: ticket.technician,
  loggedAt: ticket.loggedAt.toISOString(),
  resolvedAt: iso(ticket.resolvedAt),
  attachments,
});

const severityRank = (severity: string): number =>
  (BOX_BUILD_REWORK_SEVERITIES as readonly string[]).indexOf(severity);

/** The contract's order: worst severity first, then newest first. */
export const compareRework = (a: DashboardRework, b: DashboardRework): number =>
  severityRank(a.severity) - severityRank(b.severity) ||
  b.loggedAt.localeCompare(a.loggedAt);

export const toDashboardMedia = (
  row: BoxBuildMediaWithDocumentRow,
  url: string,
): DashboardMedia => ({
  id: row.id,
  kind: row.kind as DashboardMedia['kind'],
  section: row.stage as DashboardMedia['section'],
  reworkTicketId: row.reworkTicketId,
  caption: row.caption,
  fileName: row.fileName,
  url,
  capturedAt: row.capturedAt.toISOString(),
});

// ── Commercials ─────────────────────────────────────────────────────────────

/** The accepted offer in customer-facing figures: line totals and the sheet's own sums. The
 *  vendor's sourced, landed and margin columns stay on the vendor's side of the sheet. */
export const toDashboardQuote = (input: {
  offer: BoxBuildQuoteOfferRow;
  vendorName: string;
  lines: readonly BoxBuildQuoteLineRow[];
  acceptedAt: Date | null;
}): DashboardQuote => ({
  offerId: input.offer.id,
  vendorOrg: { id: input.offer.quotedByOrgId, name: input.vendorName },
  currency: input.offer.currency,
  lines: input.lines.map((line) => ({
    lineKind: line.lineKind,
    sectionKey: LINE_SECTIONS[line.lineKind],
    label: LINE_LABELS[line.lineKind],
    amount: line.totalQuotedAmount,
  })),
  subtotal: input.offer.subtotalAmount,
  taxRateBps: input.offer.taxRateBps,
  taxAmount: input.offer.taxAmount,
  total: input.offer.totalAmount,
  acceptedAt: iso(input.acceptedAt),
});

const MILESTONE_STATUSES: Record<string, DashboardMilestone['status']> = {
  pending: 'PENDING',
  awaiting_payment: 'DUE',
  paid: 'PAID',
  cancelled: 'CANCELLED',
};

export const toDashboardMilestone = (
  row: BoxBuildInstallmentWithPaidAtRow,
  currency: string,
): DashboardMilestone => ({
  id: row.id,
  sequence: row.sequence,
  // The label is optional on an installment; the contract's is not.
  label:
    row.label ??
    `${row.kind === 'milestone' ? 'Milestone' : 'Installment'} ${row.sequence}`,
  kind: row.kind,
  amount: toDecimal(BigInt(row.amount)),
  currency,
  status: MILESTONE_STATUSES[row.status] ?? 'PENDING',
  dueDate: row.dueDate,
  paidAt: iso(row.paidAt),
});
