import {
  BOX_BUILD_COSTING_AUTO_CHECK_KEYS,
  BOX_BUILD_COSTING_CHECK_STATUSES,
  BOX_BUILD_COSTING_CHECK_VERDICTS,
  BOX_BUILD_COSTING_MANUAL_CHECK_KEYS,
  BOX_BUILD_COSTING_STAGES,
  BOX_BUILD_LINE_KINDS,
  CURRENCIES,
} from '../../shared/constants/constants.js';
import { moneySchema } from '../../shared/helpers/money.js';
import { boundedArray } from '../../shared/helpers/zod-bounds.js';
import { z } from '../../shared/zod.js';
import { boxbuildClientTermsSheetSchema } from './boxbuild.quotes.schema.js';

/**
 * Box build costing sheet schemas — one SKU's quote workbook, the checks run on it, and the
 * "Send to client" that turns checked sheets into the vendor's quote offer.
 *
 * `costingSheetDataSchema` is exactly the engine's `CostingSheetData`
 * (boxbuild.costing.engine.ts): the service hands the parsed body straight to
 * `calculateCosting`, so a field that drifted here would fail to compile there. Money inside a
 * sheet is a USD float, as the engine works in, and rounding happens once — where a figure
 * leaves for the customer's quote, as a 2dp string.
 */

// ── Sheet data (request and response) ───────────────────────────────

/** Workbook cells are often blank, so text may be empty; it is bounded, never trimmed. */
const text = z.string().max(2000);
/** Notes and station operations run longer than any other cell. */
const longText = z.string().max(4000);
/** A finite, non-negative figure. Zod's number already refuses NaN and Infinity; the ceiling
 *  keeps a typo from turning into a figure no money column could hold. */
const figure = z.number().min(0).max(1e12);
/** A percentage as a fraction: 0.03 is 3%. */
const fraction = z.number().min(0).max(1);
/** Client-generated (a uuid or a short code like "A-12"), unique within its list. */
const rowId = z.string().min(1).max(64);

/** Rejects a list whose ids repeat: the engine and the grid both look rows up by id. */
const uniqueIds = <T extends { id: string }>(rows: T[], ctx: z.RefinementCtx): void => {
  const seen = new Set<string>();
  rows.forEach((row, index) => {
    if (seen.has(row.id)) {
      ctx.addIssue({
        code: 'custom',
        path: [index, 'id'],
        message: `id "${row.id}" is used more than once`,
      });
    }
    seen.add(row.id);
  });
};

export const costingInputsSchema = z
  .object({
    // Units in the quoted year — the quantity every offer sub-line is written at, so a whole
    // number.
    volume: z.number().int().min(0).max(1_000_000_000),
    purchaseLot: figure,
    fxInrPerUsd: figure,
    landedCostPct: fraction,
    materialOverheadPct: fraction,
    profitPct: fraction,
    smtPerPadInr: figure,
    bgaPerDeviceInr: figure,
    doubleSidedPerBoardInr: figure,
    thtPerPinInr: figure,
    aoiXrayPerBoardInr: figure,
    programmingTestPerBoardInr: figure,
    depanelPerBoardInr: figure,
    labourPerMinuteInr: figure,
    testStationPerMinuteInr: figure,
    agingPerUnitInr: figure,
    pcbLayers: figure,
    pcbLengthMm: figure,
    pcbWidthMm: figure,
    pcbPanelLossPct: fraction,
    pcbPricePerM2Usd: figure,
  })
  .strict()
  .openapi('CostingInputs');

export const costingBomLineSchema = z
  .object({
    id: rowId,
    section: z.enum(['pcba', 'boxBuild']),
    lineNo: text,
    partNo: text,
    description: text,
    category: text,
    package: text,
    mount: text,
    qtyPerUnit: figure,
    make: text,
    mpn: text,
    refDes: text,
    padsPerPart: figure,
    pinsPerPart: figure,
    unitPriceUsd: figure,
    priceBreak: text,
    priceSource: text,
    priceStatus: z.enum(['priced', 'estimate', 'budgetary', 'passThrough']),
    statusLabel: text,
    attritionPct: fraction,
    notes: longText,
    isBarePcb: z.boolean(),
  })
  .strict()
  .openapi('CostingBomLine');

export const costingStationSchema = z
  .object({
    id: rowId,
    name: text,
    mode: text,
    cycleTimeSec: figure,
    timeBasis: text,
    operators: figure,
    costType: z.enum(['labour', 'test']),
    operations: longText,
    equipment: text,
    controls: text,
    source: text,
  })
  .strict()
  .openapi('CostingStation');

export const costingNreLineSchema = z
  .object({
    id: rowId,
    item: text,
    amountUsd: figure,
    status: text,
    basis: text,
  })
  .strict()
  .openapi('CostingNreLine');

export const costingCostDownProposalSchema = z
  .object({
    id: rowId,
    code: text,
    tier: z.enum(['t0', 't1', 't2', 'memory', 'memoryAlt']),
    confidence: z.enum(['approved', 'high', 'medium', 'low']),
    partNo: text,
    refDes: text,
    // References are not enforced: the engine falls back when one dangles, and refusing the
    // save would lose a preparer's typing while they re-link a proposal.
    bomLineId: rowId.nullable(),
    basedOnProposalId: rowId.nullable(),
    savingKind: z.enum(['material', 'conversion']),
    currentPart: text,
    proposedPart: text,
    qtyPerUnit: figure,
    currentUnitUsd: figure,
    proposedUnitUsd: figure,
    onApprovedList: text,
    verification: longText,
    openPoints: longText,
    priceEvidence: text,
  })
  .strict()
  .openapi('CostingCostDownProposal');

export const costingOpenItemSchema = z
  .object({
    id: rowId,
    item: text,
    type: text,
    priceImpact: text,
    action: text,
  })
  .strict()
  .openapi('CostingOpenItem');

// Each list is counted before its rows are parsed (shared/helpers/zod-bounds.ts): parsed row by
// row first, a body of empty rows would cost one issue per field per row before the bound
// refused it.
export const costingSheetDataSchema = z
  .object({
    inputs: costingInputsSchema,
    bomLines: boundedArray(costingBomLineSchema, 1000).superRefine(uniqueIds),
    stations: boundedArray(costingStationSchema, 100).superRefine(uniqueIds),
    nreLines: boundedArray(costingNreLineSchema, 200).superRefine(uniqueIds),
    costDown: boundedArray(costingCostDownProposalSchema, 500).superRefine(uniqueIds),
    openItems: boundedArray(costingOpenItemSchema, 200).superRefine(uniqueIds),
  })
  .strict()
  .openapi('CostingSheetData');

export type CostingSheetDataInput = z.infer<typeof costingSheetDataSchema>;

// ── Engine result (response only) ───────────────────────────────────

const costingSummarySchema = z
  .object({
    pcbUnitPriceUsd: z.number(),
    pcbaComponentsUsd: z.number(),
    pcbaEstimatesUsd: z.number(),
    pcbaMemoryUsd: z.number(),
    barePcbUsd: z.number(),
    pcbaOverheadUsd: z.number(),
    pcbaMaterialUsd: z.number(),
    smtPlacementUsd: z.number(),
    bgaAdderUsd: z.number(),
    doubleSidedUsd: z.number(),
    thtSolderingUsd: z.number(),
    aoiXrayUsd: z.number(),
    programmingTestUsd: z.number(),
    depanelUsd: z.number(),
    pcbaConversionUsd: z.number(),
    pcbaCostUsd: z.number(),
    boxPartsUsd: z.number(),
    boxBudgetaryUsd: z.number(),
    boxPackagingUsd: z.number(),
    boxPassThroughUsd: z.number(),
    boxOverheadUsd: z.number(),
    boxMaterialUsd: z.number(),
    assemblyLabourUsd: z.number(),
    testStationsUsd: z.number(),
    agingUsd: z.number(),
    boxConversionUsd: z.number(),
    totalCostUsd: z.number(),
    profitUsd: z.number(),
    unitPriceUsd: z.number(),
    tbqAtBudgetaryUsd: z.number(),
    unitPriceExMemoryUsd: z.number(),
    pcbaOnlyPriceUsd: z.number(),
    contractValueUsd: z.number(),
    materialShareOfPrice: z.number(),
    priceAfterAllCostDownUsd: z.number(),
    nreTotalUsd: z.number(),
  })
  .openapi('CostingSummary');

/** The engine's `CostingResult`, as stored at the last save. Every figure is a USD float. */
export const costingResultSchema = z
  .object({
    lines: z.array(
      z.object({
        id: z.string(),
        unitPriceUsd: z.number(),
        padsTotal: z.number(),
        pinsTotal: z.number(),
        extUsd: z.number(),
        extInr: z.number(),
        shareOfMaterial: z.number(),
      }),
    ),
    materialPcbaUsd: z.number(),
    materialBoxBuildUsd: z.number(),
    materialTotalUsd: z.number(),
    conversion: z.object({
      smtPads: z.number(),
      bgaBalls: z.number(),
      chipPads0402or0201: z.number(),
      thtPins: z.number(),
      smtPlacements: z.number(),
      thtParts: z.number(),
      bgaDevices: z.number(),
      uniquePcbaLines: z.number(),
      labourMinutes: z.number(),
      testMinutes: z.number(),
      padsByPackage: z.array(
        z.object({ package: z.string(), parts: z.number(), padsTotal: z.number() }),
      ),
    }),
    summary: costingSummarySchema,
    costDown: z.object({
      steps: z.array(
        z.object({
          key: z.enum([
            'quote',
            't0',
            't1High',
            't1Medium',
            't1Low',
            't2',
            'memory',
            'all',
            'memoryAlt',
          ]),
          proposals: z.number(),
          materialSavingUsd: z.number(),
          priceImpactUsd: z.number(),
          priceAfterUsd: z.number(),
          cutVsQuote: z.number(),
        }),
      ),
      proposals: z.array(
        z.object({
          id: z.string(),
          qtyPerUnit: z.number(),
          currentUnitUsd: z.number(),
          materialSavingUsd: z.number(),
          priceImpactUsd: z.number(),
        }),
      ),
    }),
    topDrivers: z.array(
      z.object({
        id: z.string(),
        extUsd: z.number(),
        share: z.number(),
        cumulativeShare: z.number(),
      }),
    ),
  })
  .openapi('CostingResult');

// ── Checks ──────────────────────────────────────────────────────────

export const costingAutoCheckSchema = z
  .object({
    key: z.enum(BOX_BUILD_COSTING_AUTO_CHECK_KEYS),
    label: z.string(),
    status: z.enum(BOX_BUILD_COSTING_CHECK_STATUSES),
    detail: z.string(),
  })
  .openapi('CostingAutoCheck');

export type CostingAutoCheck = z.infer<typeof costingAutoCheckSchema>;

export const costingManualCheckSchema = z
  .object({
    key: z.enum(BOX_BUILD_COSTING_MANUAL_CHECK_KEYS),
    label: z.string(),
    checked: z.boolean(),
    comment: z.string(),
  })
  .openapi('CostingManualCheck');

/** A member as a sheet names them — the name only, never the email. Null where the member never
 *  set one. */
const memberNameSchema = z.object({ name: z.string().nullable() });

/** The last check run on a sheet: the automatic checks as they stood, the checklist, and the
 *  verdict (`null` never appears on a stored check today; it is kept for a saved-but-undecided
 *  check). */
export const costingCheckSchema = z
  .object({
    ranAt: z.string().datetime(),
    ranBy: memberNameSchema,
    autoChecks: z.array(costingAutoCheckSchema),
    manualChecks: z.array(costingManualCheckSchema),
    verdict: z.enum(BOX_BUILD_COSTING_CHECK_VERDICTS).nullable(),
    note: z.string(),
  })
  .openapi('CostingCheck');

export const runCostingChecksResponseSchema = z
  .object({ autoChecks: z.array(costingAutoCheckSchema) })
  .openapi('CostingAutoChecks');

export type RunCostingChecksResponse = z.infer<typeof runCostingChecksResponseSchema>;

// ── Sheet responses ─────────────────────────────────────────────────

/** What every sheet response carries beside its workbook. */
const costingSheetHeaderShape = {
  id: z.string().uuid(),
  projectId: z.string().uuid(),
  vendorOrgId: z.string().uuid(),
  title: z.string(),
  skuCode: z.string(),
  templateKey: z.string(),
  stage: z.enum(BOX_BUILD_COSTING_STAGES),
  // Counts reopenings, not saves: the unit a check approves and a send quotes.
  revision: z.number().int(),
  check: costingCheckSchema.nullable(),
  // The revision in (or last in) the quote forwarded to the customer; null if never sent.
  sentRevision: z.number().int().nullable(),
  preparedBy: memberNameSchema.nullable(),
  checkedBy: memberNameSchema.nullable(),
  checkedAt: z.string().datetime().nullable(),
  sentAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  // The optimistic-concurrency token a save must send back as `expectedUpdatedAt`.
  updatedAt: z.string().datetime(),
};

/** One costing sheet whole: the workbook as typed and the server's calculation of it. */
export const costingSheetSchema = z
  .object({
    ...costingSheetHeaderShape,
    data: costingSheetDataSchema,
    result: costingResultSchema,
  })
  .openapi('CostingSheet');

export type CostingSheet = z.infer<typeof costingSheetSchema>;

/** The figures a sheet card shows, lifted from the stored result so a list never ships the
 *  workbook. */
export const costingSheetSummarySchema = z
  .object({
    unitPriceUsd: z.number(),
    totalCostUsd: z.number(),
    contractValueUsd: z.number(),
    nreTotalUsd: z.number(),
    volume: z.number(),
    fxInrPerUsd: z.number(),
    bomLineCount: z.number().int(),
  })
  .openapi('CostingSheetSummary');

export const costingSheetListItemSchema = z
  .object({ ...costingSheetHeaderShape, summary: costingSheetSummarySchema })
  .openapi('CostingSheetListItem');

export type CostingSheetListItem = z.infer<typeof costingSheetListItemSchema>;

/**
 * What the customer currently has from this vendor org's costing: the forwarded offer, which
 * sheets (at which revisions) it was written from, and whether those sheets have moved on since.
 * `isStale` is true when a sheet in the forwarded quote was reopened or re-revised, or a sheet
 * still marked sent is no longer in the quote the customer has.
 */
export const clientQuoteStateSchema = z
  .object({
    forwardedOfferId: z.string().uuid().nullable(),
    sentAt: z.string().datetime().nullable(),
    sheetIds: z.array(z.string().uuid()),
    sentRevisions: z.record(z.string(), z.number().int()),
    isStale: z.boolean(),
  })
  .openapi('ClientQuoteState');

export type ClientQuoteState = z.infer<typeof clientQuoteStateSchema>;

export const costingSheetListSchema = z
  .object({
    sheets: z.array(costingSheetListItemSchema),
    clientQuote: clientQuoteStateSchema,
  })
  .openapi('CostingSheetList');

export type CostingSheetList = z.infer<typeof costingSheetListSchema>;

// ── Sheet requests ──────────────────────────────────────────────────

const titleSchema = z.string().trim().min(1).max(200);
const skuCodeSchema = z.string().trim().min(1).max(64);

/**
 * A new sheet. With `data` it starts from that workbook; with `copyFromSheetId` from another of
 * this org's sheets on the project; with neither from the base template. Never both.
 */
export const createCostingSheetSchema = z
  .object({
    title: titleSchema,
    skuCode: skuCodeSchema,
    data: costingSheetDataSchema.optional(),
    copyFromSheetId: z.string().uuid().optional(),
  })
  .strict()
  .refine((body) => body.data === undefined || body.copyFromSheetId === undefined, {
    message: 'Send either data or copyFromSheetId, not both',
    path: ['copyFromSheetId'],
  })
  .openapi('CreateCostingSheet');

export type CreateCostingSheetInput = z.infer<typeof createCostingSheetSchema>;

/**
 * Save a sheet whole. `expectedRevision` and `expectedUpdatedAt` are what the client last read:
 * if the sheet has moved since, the save is refused (409 BOXBUILD_COSTING_STALE) rather than
 * overwriting someone else's work. Never carries a result — the server computes it.
 */
export const updateCostingSheetSchema = z
  .object({
    title: titleSchema.optional(),
    skuCode: skuCodeSchema.optional(),
    data: costingSheetDataSchema,
    expectedRevision: z.number().int().min(1),
    expectedUpdatedAt: z.iso.datetime({ offset: true }),
  })
  .strict()
  .openapi('UpdateCostingSheet');

export type UpdateCostingSheetInput = z.infer<typeof updateCostingSheetSchema>;

/**
 * A checker's decision. The automatic checks are re-run by the server at this moment and stored
 * with it; the client sends only the checklist, the verdict and the note. A manual check missing
 * from the list counts as unticked. Sending a sheet back needs a note saying why.
 */
export const checkCostingSheetSchema = z
  .object({
    manualChecks: z
      .array(
        z
          .object({
            key: z.enum(BOX_BUILD_COSTING_MANUAL_CHECK_KEYS),
            checked: z.boolean(),
            comment: z.string().trim().max(2000).default(''),
          })
          .strict(),
      )
      .max(BOX_BUILD_COSTING_MANUAL_CHECK_KEYS.length)
      .superRefine((checks, ctx) => {
        const seen = new Set<string>();
        checks.forEach((item, index) => {
          if (seen.has(item.key)) {
            ctx.addIssue({
              code: 'custom',
              path: [index, 'key'],
              message: `"${item.key}" is listed more than once`,
            });
          }
          seen.add(item.key);
        });
      }),
    verdict: z.enum(BOX_BUILD_COSTING_CHECK_VERDICTS),
    note: z.string().trim().max(4000).default(''),
  })
  .strict()
  .refine((body) => body.verdict !== 'sentBack' || body.note.length > 0, {
    message: 'A note is required to send a sheet back',
    path: ['note'],
  })
  .openapi('CheckCostingSheet');

export type CheckCostingSheetInput = z.infer<typeof checkCostingSheetSchema>;

export const reopenCostingSheetSchema = z
  .object({ note: z.string().trim().max(2000).optional() })
  .strict()
  .openapi('ReopenCostingSheet');

export type ReopenCostingSheetInput = z.infer<typeof reopenCostingSheetSchema>;

// ── Send to client ──────────────────────────────────────────────────

const MAX_SHEETS_PER_SEND = 20;

/** The query string as documented: `sheetIds` is comma-separated. */
export const clientQuotePreviewQueryShape = z.object({
  sheetIds: z.string().openapi({
    description: `Comma-separated costing sheet ids, 1 to ${MAX_SHEETS_PER_SEND}`,
    example: '6b0c…,9f1e…',
  }),
  currency: z.enum(CURRENCIES).default('USD'),
});

/** The same query, with `sheetIds` split and each one checked. */
export const clientQuotePreviewQuerySchema = clientQuotePreviewQueryShape.transform(
  (query, ctx) => {
    const sheetIds = [
      ...new Set(
        query.sheetIds
          .split(',')
          .map((id) => id.trim())
          .filter(Boolean),
      ),
    ];
    if (sheetIds.length < 1 || sheetIds.length > MAX_SHEETS_PER_SEND) {
      ctx.addIssue({
        code: 'custom',
        path: ['sheetIds'],
        message: `between 1 and ${MAX_SHEETS_PER_SEND} sheet ids are required`,
      });
      return z.NEVER;
    }
    const invalid = sheetIds.filter((id) => !z.string().uuid().safeParse(id).success);
    if (invalid.length > 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['sheetIds'],
        message: `not a valid id: ${invalid.join(', ')}`,
      });
      return z.NEVER;
    }
    return { sheetIds, currency: query.currency };
  },
);

export type ClientQuotePreviewQuery = z.infer<typeof clientQuotePreviewQuerySchema>;

/**
 * Send checked sheets to the customer as this org's box build quote: the sender's offer is
 * written from them (one sub-line per sheet in each category) and forwarded, with these terms.
 */
export const sendClientQuoteSchema = z
  .object({
    sheetIds: z
      .array(z.string().uuid())
      .min(1)
      .max(MAX_SHEETS_PER_SEND)
      .refine((ids) => new Set(ids).size === ids.length, {
        message: 'a sheet is listed more than once',
      }),
    currency: z.enum(CURRENCIES),
    validUntil: z.iso.date().openapi({ example: '2026-12-31' }),
    paymentTerms: z.string().trim().max(2000),
    deliveryTerms: z.string().trim().max(2000),
    leadTime: z.string().trim().max(2000),
    assumptions: z.array(z.string().trim().min(1).max(2000)).max(100),
    includeOpenItems: z.boolean(),
    note: z.string().trim().max(2000).optional(),
  })
  .strict()
  .openapi('SendClientQuote');

export type SendClientQuoteInput = z.infer<typeof sendClientQuoteSchema>;

/**
 * What the customer would be shown for these sheets in this currency — the same per-SKU figures
 * a send stores, worked out by the same rule — plus what would stop a send: sheets not yet
 * checked, categories with a price that this project does not buy, and categories the sheets
 * price at nothing where the caller's offer holds a price typed by hand.
 */
export const clientQuotePreviewSchema = z
  .object({
    currency: z.enum(CURRENCIES),
    sheets: z.array(boxbuildClientTermsSheetSchema),
    // Σ contractValue — what the offer's subtotal would be.
    subtotal: moneySchema,
    nreTotal: moneySchema,
    // The open items a send would list with includeOpenItems: duplicates across SKUs folded, and
    // items typed "Internal" left out — those never leave the vendor.
    openItems: z.array(
      z.object({ item: z.string(), type: z.string(), action: z.string() }),
    ),
    notCheckedSheetIds: z.array(z.string().uuid()),
    outOfScopeLineKinds: z.array(z.enum(BOX_BUILD_LINE_KINDS)),
    // Categories every sheet prices at 0 while the caller's own offer (the one their send would
    // write) holds a hand-typed price there; a send refuses rather than zero them.
    handPricedLineKinds: z.array(z.enum(BOX_BUILD_LINE_KINDS)),
  })
  .openapi('ClientQuotePreview');

export type ClientQuotePreview = z.infer<typeof clientQuotePreviewSchema>;

export const sendClientQuoteResponseSchema = z
  .object({
    offerId: z.string().uuid(),
    forwardedOfferId: z.string().uuid().nullable(),
    sheets: z.array(costingSheetListItemSchema),
  })
  .openapi('SendClientQuoteResult');

export type SendClientQuoteResponse = z.infer<typeof sendClientQuoteResponseSchema>;
