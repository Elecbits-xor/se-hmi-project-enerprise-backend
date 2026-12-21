import {
  BOX_BUILD_CLOSURE_MODES,
  BOX_BUILD_TRACE_STAGE_STATUSES,
  BOX_BUILD_TRACE_UNIT_STATUSES,
} from '../../shared/constants/constants.js';
import { boundedArray, completeObject } from '../../shared/helpers/zod-bounds.js';
import { z } from '../../shared/zod.js';
import {
  checkUniqueKeys,
  count,
  heading,
  isoDate,
  key,
  nonEmpty,
  NON_EMPTY,
  text,
} from './boxbuild.clientReport.schema.js';

/**
 * Box build traceability schemas — the per-unit record of a build: which stations each unit
 * passed and with what result, which serials were married to it (chip, PCB, battery, cable), the
 * carton it was packed in and the invoice that carton left on. Written by the building vendor in
 * batches, read by that vendor and by the customer who owns the project.
 *
 * Also the project's closure: the vendor's statement that the build was made and delivered
 * outside the platform's production flow, which the dashboard then reads as completed.
 */

const traceStageStatus = z.enum(BOX_BUILD_TRACE_STAGE_STATUSES);
const traceUnitStatus = z.enum(BOX_BUILD_TRACE_UNIT_STATUSES);

/** A serial as it is printed: no spaces, and the separators labels use. */
const traceId = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9._/:-]{1,100}$/, 'must be 1 to 100 letters, digits or . _ / : -');

const imei = z.string().regex(/^\d{15}$/, 'must be 15 digits');

// A station's clock, with its offset, so a time read in India and one read here are the same.
const stationTime = z.string().datetime({ offset: true });

// The batch a request may carry: a 10,000-unit build goes up in a few dozen calls, and one call
// stays well inside its body limit (boxbuild.body.ts).
export const MAX_TRACE_UNITS_PER_SAVE = 500;
export const MAX_TRACE_CARTONS_PER_SAVE = 1000;
export const MAX_TRACE_STAGES = 30;

// ── Requests ────────────────────────────────────────────────────────

const traceStageDefSchema = completeObject({
  key,
  label: heading(100),
  // The part of the line it belongs to (PCBA, Assembly, Packing), which the page groups by.
  group: heading(100),
  description: text(500).nullable(),
});

/** The stations the build's units are traced through, in line order. Replaces the last set. */
export const saveTraceSetupSchema = z
  .object({
    stages: boundedArray(traceStageDefSchema, MAX_TRACE_STAGES)
      .refine(nonEmpty, NON_EMPTY)
      .superRefine((stages, ctx) => checkUniqueKeys(stages, [], ctx)),
  })
  .strict()
  .openapi('SaveTraceSetup');

export type SaveTraceSetupInput = z.infer<typeof saveTraceSetupSchema>;

const traceCartonInputSchema = completeObject({
  cartonId: traceId,
  packedAt: stationTime.nullable(),
  unitCount: count,
  // The accessory packs boxed with the units, by their own labels.
  standeePacks: boundedArray(traceId, 10),
  dispatchInvoice: text(100).nullable(),
  dispatchedOn: isoDate.nullable(),
  note: text(300).nullable(),
});

/** Cartons, created or replaced by `cartonId`. */
export const saveTraceCartonsSchema = z
  .object({
    cartons: boundedArray(traceCartonInputSchema, MAX_TRACE_CARTONS_PER_SAVE)
      .refine(nonEmpty, NON_EMPTY)
      .superRefine((cartons, ctx) => {
        const seen = new Set<string>();
        cartons.forEach((carton, index) => {
          if (seen.has(carton.cartonId)) {
            ctx.addIssue({
              code: 'custom',
              path: [index, 'cartonId'],
              message: `carton "${carton.cartonId}" is in the batch more than once`,
            });
          }
          seen.add(carton.cartonId);
        });
      }),
  })
  .strict()
  .openapi('SaveTraceCartons');

export type SaveTraceCartonsInput = z.infer<typeof saveTraceCartonsSchema>;

const traceUnitStageSchema = completeObject({
  key,
  status: traceStageStatus,
  station: text(100).nullable(),
  at: stationTime.nullable(),
  attempts: count.nullable(),
  failReason: text(300).nullable(),
});

const traceUnitInputSchema = completeObject({
  imei,
  chipId: traceId.nullable(),
  pcbId: traceId.nullable(),
  batterySn: traceId.nullable(),
  cableId: traceId.nullable(),
  cartonId: traceId.nullable(),
  status: traceUnitStatus,
  statusNote: text(300).nullable(),
  stages: boundedArray(traceUnitStageSchema, MAX_TRACE_STAGES).superRefine(
    (stages, ctx) => checkUniqueKeys(stages, [], ctx),
  ),
});

/**
 * Units, created or replaced by IMEI. Each stage key must be one of the build's traced stations,
 * which the service checks against the stored setup.
 */
export const saveTraceUnitsSchema = z
  .object({
    units: boundedArray(traceUnitInputSchema, MAX_TRACE_UNITS_PER_SAVE)
      .refine(nonEmpty, NON_EMPTY)
      .superRefine((units, ctx) => {
        const seen = new Set<string>();
        units.forEach((unit, index) => {
          if (seen.has(unit.imei)) {
            ctx.addIssue({
              code: 'custom',
              path: [index, 'imei'],
              message: `IMEI ${unit.imei} is in the batch more than once`,
            });
          }
          seen.add(unit.imei);
        });
      }),
  })
  .strict()
  .openapi('SaveTraceUnits');

export type SaveTraceUnitsInput = z.infer<typeof saveTraceUnitsSchema>;
export type TraceUnitInput = SaveTraceUnitsInput['units'][number];
export type TraceUnitStage = TraceUnitInput['stages'][number];
export type TraceCartonInput = SaveTraceCartonsInput['cartons'][number];
export type TraceStageDef = SaveTraceSetupInput['stages'][number];

/** One page of units. `stageStatus` filters on `stage`, so it needs one. */
export const traceUnitQuerySchema = z
  .object({
    // Any part of an IMEI, chip ID, PCB ID, battery SN, cable ID or carton ID.
    search: z.string().trim().min(1).max(100).optional(),
    status: traceUnitStatus.optional(),
    stage: key.optional(),
    stageStatus: traceStageStatus.optional(),
    cartonId: traceId.optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  })
  .strict()
  .refine((query) => query.stageStatus === undefined || query.stage !== undefined, {
    path: ['stageStatus'],
    message: 'needs a stage',
  })
  .openapi('TraceUnitQuery');

export type TraceUnitQuery = z.infer<typeof traceUnitQuerySchema>;

export const imeiParamSchema = imei;

/** Close the project as built and delivered outside the platform's production flow. */
// A build is closed once it is done, so its day cannot be in the future. A day of slack, as the
// caller's calendar may already be on tomorrow while the server's UTC is not.
const isNotFuture = (day: string): boolean =>
  day <= new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

export const saveClosureSchema = z
  .object({
    mode: z.enum(BOX_BUILD_CLOSURE_MODES),
    completedOn: isoDate.refine(isNotFuture, 'cannot be in the future'),
    deliveredUnits: count,
    note: text(1000).nullable(),
  })
  .strict()
  .openapi('SaveProjectClosure');

export type SaveClosureInput = z.infer<typeof saveClosureSchema>;

// ── Responses ───────────────────────────────────────────────────────

const traceStageSchema = z
  .object({
    key: z.string(),
    label: z.string(),
    group: z.string(),
    description: z.string().nullable(),
  })
  .openapi('TraceStage');

export const traceUnitSchema = z
  .object({
    imei: z.string(),
    chipId: z.string().nullable(),
    pcbId: z.string().nullable(),
    batterySn: z.string().nullable(),
    cableId: z.string().nullable(),
    cartonId: z.string().nullable(),
    status: traceUnitStatus,
    statusNote: z.string().nullable(),
    // The carton's dispatch, which is the unit's.
    dispatchInvoice: z.string().nullable(),
    dispatchedOn: z.string().nullable(),
    stages: z.array(
      z.object({
        key: z.string(),
        status: traceStageStatus,
        station: z.string().nullable(),
        at: z.string().nullable(),
        attempts: z.number().int().nullable(),
        failReason: z.string().nullable(),
      }),
    ),
    updatedAt: z.string().datetime(),
  })
  .openapi('TraceUnit');

export type TraceUnit = z.infer<typeof traceUnitSchema>;

export const traceCartonSchema = z
  .object({
    cartonId: z.string(),
    packedAt: z.string().nullable(),
    // As printed on the carton, and how many traced units name it.
    unitCount: z.number().int(),
    unitsRecorded: z.number().int(),
    standeePacks: z.array(z.string()),
    dispatchInvoice: z.string().nullable(),
    dispatchedOn: z.string().nullable(),
    note: z.string().nullable(),
  })
  .openapi('TraceCarton');

export type TraceCarton = z.infer<typeof traceCartonSchema>;

const stageCountSchema = z.object({
  key: z.string(),
  pass: z.number().int(),
  fail: z.number().int(),
  done: z.number().int(),
  pending: z.number().int(),
  skipped: z.number().int(),
});

export type TraceStageCount = z.infer<typeof stageCountSchema>;

const unitStatusCountsSchema = z.object({
  dispatched: z.number().int(),
  packed: z.number().int(),
  in_progress: z.number().int(),
  failed: z.number().int(),
  scrapped: z.number().int(),
});

export type TraceUnitStatusCounts = z.infer<typeof unitStatusCountsSchema>;

export const traceSummarySchema = z
  .object({
    vendorOrg: z.object({ id: z.string().uuid(), name: z.string() }),
    stages: z.array(traceStageSchema),
    updatedAt: z.string().datetime(),
    totals: z.object({
      units: z.number().int(),
      cartons: z.number().int(),
      byStatus: unitStatusCountsSchema,
    }),
    // Per traced station, how many units hold each result there. A unit with no entry for a
    // station is in none of its counts.
    stageCounts: z.array(stageCountSchema),
    // The cartons by the invoice they left on; null invoice for those with none on record that
    // hold units.
    dispatches: z.array(
      z.object({
        invoice: z.string().nullable(),
        dispatchedOn: z.string().nullable(),
        cartons: z.number().int(),
        units: z.number().int(),
      }),
    ),
  })
  .openapi('TraceSummary');

export type TraceSummary = z.infer<typeof traceSummarySchema>;

export const projectClosureSchema = z
  .object({
    mode: z.enum(BOX_BUILD_CLOSURE_MODES),
    completedOn: z.string(),
    deliveredUnits: z.number().int(),
    note: z.string().nullable(),
    vendorOrg: z.object({ id: z.string().uuid(), name: z.string() }),
    // When the closure as it stands was saved, and by whom: a correction moves both. `closedBy`
    // is null once that person has left the org.
    closedAt: z.string().datetime(),
    closedBy: z.object({ name: z.string().nullable() }).nullable(),
  })
  .openapi('ProjectClosure');

export type ProjectClosure = z.infer<typeof projectClosureSchema>;

/** The trace's headline and the project's closure; each null until it is recorded. */
export const traceSummaryResponseSchema = z
  .object({
    summary: traceSummarySchema.nullable(),
    closure: projectClosureSchema.nullable(),
  })
  .openapi('TraceSummaryResponse');

export type TraceSummaryResponse = z.infer<typeof traceSummaryResponseSchema>;

export const traceUnitListResponseSchema = z
  .object({
    units: z.array(traceUnitSchema),
    pagination: z.object({
      total: z.number().int(),
      limit: z.number().int(),
      offset: z.number().int(),
    }),
  })
  .openapi('TraceUnitList');

export type TraceUnitListResponse = z.infer<typeof traceUnitListResponseSchema>;

export const traceUnitDetailResponseSchema = z
  .object({ unit: traceUnitSchema, carton: traceCartonSchema.nullable() })
  .openapi('TraceUnitDetail');

export type TraceUnitDetailResponse = z.infer<typeof traceUnitDetailResponseSchema>;

export const traceSetupResponseSchema = z
  .object({ stages: z.array(traceStageSchema), updatedAt: z.string().datetime() })
  .openapi('TraceSetup');

export type TraceSetupResponse = z.infer<typeof traceSetupResponseSchema>;

export const traceBatchResponseSchema = z
  .object({
    saved: z.number().int(),
    created: z.number().int(),
    updated: z.number().int(),
  })
  .openapi('TraceBatchResult');

export type TraceBatchResponse = z.infer<typeof traceBatchResponseSchema>;

export const projectClosureResponseSchema = z
  .object({ closure: projectClosureSchema })
  .openapi('ProjectClosureResponse');

export type ProjectClosureResponse = z.infer<typeof projectClosureResponseSchema>;
