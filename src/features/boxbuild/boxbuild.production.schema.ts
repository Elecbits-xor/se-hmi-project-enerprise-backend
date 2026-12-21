import {
  BOX_BUILD_DASHBOARD_PHASES,
  BOX_BUILD_MEDIA_KINDS,
  BOX_BUILD_MILESTONE_STATUSES,
  BOX_BUILD_PRIORITIES,
  BOX_BUILD_REWORK_SEVERITIES,
  BOX_BUILD_REWORK_STAGES,
  BOX_BUILD_REWORK_STATUSES,
  BOX_BUILD_STATION_STATUSES,
  BOX_BUILD_UNIT_STAGES,
  BOX_BUILD_UNIT_STATUSES,
  BOX_BUILD_VERDICTS,
  INSTALLMENT_KINDS,
} from '../../shared/constants/constants.js';
import { moneySchema } from '../../shared/helpers/money.js';
import { z } from '../../shared/zod.js';
import { BOXBUILD_SECTIONS } from './boxbuild-sections/index.js';

/**
 * Box build production schemas: the one dashboard every tab renders from, and the vendor's
 * production writes. The wire contract is the frontend's
 * `src/docs/boxbuild/boxbuild-production-api-contract.md`; the shapes here are that file.
 *
 * Money is a 2dp decimal string, as on the quote sheet. Dates are ISO strings, except
 * `targetDeliveryDate`, which is a calendar day.
 */

const sectionNameSchema = z.enum(BOXBUILD_SECTIONS);
const verdictSchema = z.enum(BOX_BUILD_VERDICTS);
const dashboardPhaseSchema = z.enum(BOX_BUILD_DASHBOARD_PHASES);
const isoDateTime = z.string().datetime();
const calendarDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');

// ── Requests ────────────────────────────────────────────────────────────────

export const measurementSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    value: z.string().trim().max(200),
    limit: z.string().trim().max(200),
    verdict: verdictSchema,
  })
  .strict()
  .openapi('BoxBuildMeasurement');

export type BoxBuildMeasurement = z.infer<typeof measurementSchema>;

/**
 * The header fields the vendor sets. An absent field is left alone; `null` clears it.
 * `hold: null` is the one write allowed while on hold, since it is what lifts the hold.
 */
export const updateProductionSchema = z
  .object({
    priority: z.enum(BOX_BUILD_PRIORITIES).nullable().optional(),
    targetDeliveryDate: calendarDate.nullable().optional(),
    projectManager: z
      .object({
        name: z.string().trim().min(1).max(200),
        role: z.string().trim().min(1).max(200),
      })
      .strict()
      .nullable()
      .optional(),
    hold: z
      .object({ reason: z.string().trim().min(1).max(2000) })
      .strict()
      .nullable()
      .optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: 'At least one field is required',
  })
  .openapi('UpdateBoxBuildProduction');

export type UpdateProductionInput = z.infer<typeof updateProductionSchema>;

// Defaulted so a start or complete sent with no body at all is a stage change with no note,
// not a 400 about a body the caller had nothing to put in.
export const stageNoteSchema = z
  .object({ note: z.string().trim().max(2000).optional() })
  .strict()
  .default({})
  .openapi('BoxBuildStageNote');

export type StageNoteInput = z.infer<typeof stageNoteSchema>;

/**
 * A batch stage's status, set directly. Any status may follow any other — the vendor reports
 * where a stage stands, including a stage that has to be reopened or is blocked on a part.
 */
export const stageStatusSchema = z
  .object({
    status: z.enum(BOX_BUILD_STATION_STATUSES),
    note: z.string().trim().max(2000).optional(),
  })
  .strict()
  .openapi('SetBoxBuildStageStatus');

export type StageStatusInput = z.infer<typeof stageStatusSchema>;

const serialSchema = z.string().trim().min(1).max(100);

/** Either an explicit serial list, or a count and a prefix the server numbers from. */
export const registerUnitsSchema = z
  .union([
    z
      .object({
        serialNumbers: z
          .array(serialSchema)
          .min(1)
          .max(10000)
          .refine((list) => new Set(list).size === list.length, {
            message: 'Serial numbers must be unique',
          }),
      })
      .strict(),
    z
      .object({
        count: z.number().int().min(1).max(10000),
        prefix: z
          .string()
          .trim()
          .min(1)
          .max(50)
          .regex(/^[A-Za-z0-9_-]+$/, 'Letters, digits, - and _ only'),
      })
      .strict(),
  ])
  .openapi('RegisterBoxBuildUnits');

export type RegisterUnitsInput = z.infer<typeof registerUnitsSchema>;

export const recordRunSchema = z
  .object({
    stage: sectionNameSchema,
    verdict: verdictSchema,
    measurements: z.array(measurementSchema).max(200).optional(),
    note: z.string().trim().max(2000).optional(),
    defect: z
      .object({
        defectCategory: z.string().trim().min(1).max(200),
        severity: z.enum(BOX_BUILD_REWORK_SEVERITIES),
        issueDescription: z.string().trim().min(1).max(4000),
      })
      .strict()
      .optional(),
  })
  .strict()
  // A FAIL opens a ticket, and a ticket without a defect says nothing about what to rework.
  .refine((body) => body.verdict !== 'FAIL' || body.defect !== undefined, {
    message: 'defect is required when the verdict is FAIL',
    path: ['defect'],
  })
  .openapi('RecordBoxBuildUnitRun');

export type RecordRunInput = z.infer<typeof recordRunSchema>;

export const updateReworkSchema = z
  .object({
    defectCategory: z.string().trim().min(1).max(200).optional(),
    severity: z.enum(BOX_BUILD_REWORK_SEVERITIES).optional(),
    issueDescription: z.string().trim().min(1).max(4000).optional(),
    rootCause: z.string().trim().max(4000).nullable().optional(),
    reworkAction: z.string().trim().max(4000).nullable().optional(),
    technician: z.string().trim().max(200).nullable().optional(),
    status: z.enum(['IN_REWORK', 'RESOLVED', 'SCRAPPED']).optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: 'At least one field is required',
  })
  .openapi('UpdateBoxBuildReworkTicket');

export type UpdateReworkInput = z.infer<typeof updateReworkSchema>;

export const attachMediaSchema = z
  .object({
    documentId: z.string().uuid(),
    stage: sectionNameSchema,
    kind: z.enum(BOX_BUILD_MEDIA_KINDS),
    caption: z.string().trim().max(500).optional(),
    reworkTicketId: z.string().uuid().optional(),
  })
  .strict()
  .openapi('AttachBoxBuildProductionMedia');

export type AttachMediaInput = z.infer<typeof attachMediaSchema>;

// ── The dashboard ───────────────────────────────────────────────────────────

const orgRefSchema = z.object({ id: z.string().uuid(), name: z.string() });

export const boxBuildDashboardProjectSchema = z
  .object({
    projectId: z.string().uuid(),
    projectName: z.string(),
    industry: z.string(),
    boardsCount: z.number().int(),
    totalUnits: z.number().int(),
    currency: z.string(),
    targetCostPerUnit: moneySchema.nullable(),
    estimatedTimeline: z.string().nullable(),
    createdAt: isoDateTime,
    requirementsSubmittedAt: isoDateTime.nullable(),
    dashboardPhase: dashboardPhaseSchema,
    heldFromPhase: dashboardPhaseSchema.nullable(),
    holdReason: z.string().nullable(),
    priority: z.enum(BOX_BUILD_PRIORITIES).nullable(),
    targetDeliveryDate: calendarDate.nullable(),
    projectManager: z.object({ name: z.string(), role: z.string() }).nullable(),
    productionStartedAt: isoDateTime.nullable(),
    productionCompletedAt: isoDateTime.nullable(),
    // Production has started, so the customer's project is read-only except for paying.
    isProductionLocked: z.boolean(),
    vendorOrg: orgRefSchema.nullable(),
  })
  .openapi('BoxBuildDashboardProject');

export const boxBuildStationSchema = z
  .object({
    key: sectionNameSchema,
    kind: z.enum(['batch', 'unit']),
    status: z.enum(BOX_BUILD_STATION_STATUSES),
    isSuppliedByCustomer: z.boolean(),
    totalUnits: z.number().int(),
    unitsInProgress: z.number().int(),
    unitsPassed: z.number().int(),
    unitsFailed: z.number().int(),
    startedAt: isoDateTime.nullable(),
    completedAt: isoDateTime.nullable(),
    note: z.string().nullable(),
    specs: z.array(z.object({ label: z.string(), value: z.string() })),
  })
  .openapi('BoxBuildStation');

export type BoxBuildStation = z.infer<typeof boxBuildStationSchema>;

export const boxBuildActionSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    description: z.string(),
    ctaLabel: z.string(),
    tab: z.enum(['reviews', 'quotes', 'po-pi', 'cost']),
    isBlocking: z.boolean(),
  })
  .openapi('BoxBuildAction');

export type BoxBuildAction = z.infer<typeof boxBuildActionSchema>;

export const boxBuildUnitSchema = z
  .object({
    id: z.string().uuid(),
    serialNumber: z.string(),
    currentStage: z.enum(BOX_BUILD_UNIT_STAGES),
    status: z.enum(BOX_BUILD_UNIT_STATUSES),
    builtAt: isoDateTime,
    verdict: verdictSchema.nullable(),
    runs: z.array(
      z.object({
        id: z.string().uuid(),
        station: sectionNameSchema,
        verdict: verdictSchema,
        testedAt: isoDateTime,
        note: z.string().nullable(),
        measurements: z.array(measurementSchema),
      }),
    ),
  })
  .openapi('BoxBuildUnit');

export const boxBuildReworkTicketSchema = z
  .object({
    id: z.string().uuid(),
    unitId: z.string().uuid(),
    serialNumber: z.string(),
    station: sectionNameSchema,
    stage: z.enum(BOX_BUILD_REWORK_STAGES),
    defectCategory: z.string(),
    severity: z.enum(BOX_BUILD_REWORK_SEVERITIES),
    status: z.enum(BOX_BUILD_REWORK_STATUSES),
    issueDescription: z.string(),
    rootCause: z.string().nullable(),
    reworkAction: z.string().nullable(),
    technician: z.string().nullable(),
    loggedAt: isoDateTime,
    resolvedAt: isoDateTime.nullable(),
    attachments: z.array(
      z.object({ id: z.string().uuid(), name: z.string(), url: z.string() }),
    ),
  })
  .openapi('BoxBuildReworkTicket');

export const boxBuildMediaSchema = z
  .object({
    id: z.string().uuid(),
    kind: z.enum(BOX_BUILD_MEDIA_KINDS),
    section: sectionNameSchema,
    reworkTicketId: z.string().uuid().nullable(),
    caption: z.string(),
    fileName: z.string(),
    url: z.string(),
    capturedAt: isoDateTime,
  })
  .openapi('BoxBuildProductionMedia');

export const boxBuildDashboardQuoteSchema = z
  .object({
    offerId: z.string().uuid(),
    vendorOrg: orgRefSchema,
    currency: z.string(),
    lines: z.array(
      z.object({
        lineKind: z.string(),
        sectionKey: sectionNameSchema,
        label: z.string(),
        amount: moneySchema,
      }),
    ),
    subtotal: moneySchema,
    taxRateBps: z.number().int(),
    taxAmount: moneySchema,
    total: moneySchema,
    acceptedAt: isoDateTime.nullable(),
  })
  .openapi('BoxBuildDashboardQuote');

export const boxBuildMilestoneSchema = z
  .object({
    id: z.string().uuid(),
    sequence: z.number().int(),
    label: z.string(),
    kind: z.enum(INSTALLMENT_KINDS),
    amount: moneySchema,
    currency: z.string(),
    status: z.enum(BOX_BUILD_MILESTONE_STATUSES),
    dueDate: calendarDate.nullable(),
    paidAt: isoDateTime.nullable(),
  })
  .openapi('BoxBuildMilestone');

export const boxBuildDashboardSchema = z
  .object({
    project: boxBuildDashboardProjectSchema,
    stations: z.array(boxBuildStationSchema),
    actions: z.array(boxBuildActionSchema),
    units: z.array(boxBuildUnitSchema),
    rework: z.array(boxBuildReworkTicketSchema),
    media: z.array(boxBuildMediaSchema),
    quote: boxBuildDashboardQuoteSchema.nullable(),
    milestones: z.array(boxBuildMilestoneSchema),
  })
  .openapi('BoxBuildDashboard');

export type BoxBuildDashboard = z.infer<typeof boxBuildDashboardSchema>;

export const PRODUCTION_ACTIONS = [
  'update_header',
  'start_stage',
  'complete_stage',
  'register_units',
  'record_run',
  'update_rework',
  'manage_media',
  'set_stage_status',
] as const;

export const vendorProductionSchema = z
  .object({
    productionOpen: z.boolean(),
    blockedReason: z
      .enum(['NOT_COMMITTED_VENDOR', 'NOT_PAID', 'EXECUTED_OFFLINE'])
      .nullable(),
    allowedActions: z.array(z.enum(PRODUCTION_ACTIONS)),
    dashboard: boxBuildDashboardSchema.nullable(),
  })
  .openapi('BoxBuildVendorProduction');

export type VendorProduction = z.infer<typeof vendorProductionSchema>;
