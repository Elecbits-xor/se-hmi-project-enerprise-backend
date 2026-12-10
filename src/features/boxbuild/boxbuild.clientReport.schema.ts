import {
  BOX_BUILD_CLIENT_REPORT_KINDS,
  type BoxBuildClientReportKind,
} from '../../shared/constants/constants.js';
import { boundedArray, completeObject } from '../../shared/helpers/zod-bounds.js';
import { z } from '../../shared/zod.js';

/**
 * Box build client report schemas — the reports a vendor publishes to the customer beside its
 * client quote, one of each kind per (project, vendor org): the BOM analysis (`BomAnalysisV1`),
 * the VA/VE proposal (`VaveV1`), the costing (`CostingV1`) and the market benchmark
 * (`BenchmarkV1`). A save stores the document whole and publishes it in the same step; the reads
 * are the vendor's and the customer's.
 *
 * The documents are what the customer's dashboard tabs render, prepared by the vendor from its
 * costing work. By design they hold no supplier names, competing quotes or supplier contacts:
 * every object is strict, so a field these shapes do not name is refused rather than stored.
 * Every list is counted before its items are parsed (shared/helpers/zod-bounds.ts). Strings are
 * trimmed and bounded and may not carry a NUL or an unpaired surrogate, which Postgres cannot
 * store in jsonb; links are https only.
 */

// ── Building blocks ─────────────────────────────────────────────────

const withoutNul = (value: string): boolean => !value.includes('\u0000');
const NO_NUL = 'must not contain the NUL character (U+0000)';
// `String.prototype.isWellFormed`, which the ES2022 typings this project builds against lack.
const isWellFormed = (value: string): boolean => !/\p{Cs}/u.test(value);
const NOT_WELL_FORMED = 'must not contain an unpaired surrogate (malformed UTF-16)';

/** Text that may be empty: a BOM line's fields come from the customer's BOM as written. */
const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine(withoutNul, NO_NUL)
    .refine(isWellFormed, NOT_WELL_FORMED);
/** A heading: trimmed, and never blank. */
const heading = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine(withoutNul, NO_NUL)
    .refine(isWellFormed, NOT_WELL_FORMED);

const isHttpsUrl = (value: string): boolean => {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
};
/** A datasheet link the customer opens: https only, so no page can be made to load another
 *  scheme from it. */
const httpsUrl = z
  .string()
  .trim()
  .max(1000)
  .refine(withoutNul, NO_NUL)
  .refine(isHttpsUrl, 'must be an https:// URL');

/*
 * A part's photo, shown small beside its MPN so an approved part and its alternate can be compared
 * at a glance. Either an https link or the picture itself, embedded as a base64 PNG, JPEG or WebP
 * data URI: embedded, the customer's browser fetches nothing from a third party to show it. Never
 * SVG, which can carry script. The cap is a generous thumbnail, not a photograph.
 */
const MAX_PART_IMAGE_CHARS = 150_000;
const IMAGE_DATA_URI = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const partImage = z
  .string()
  .trim()
  .max(MAX_PART_IMAGE_CHARS)
  .refine(
    (value) => IMAGE_DATA_URI.test(value) || (value.length <= 1000 && isHttpsUrl(value)),
    'must be an https:// URL or a base64 PNG, JPEG or WebP data URI',
  );

const key = z
  .string()
  .regex(/^[a-z0-9-]{1,60}$/, 'must be 1 to 60 lower-case letters, digits or hyphens');

// Bounded far past any real figure, as the client quote's are, so a stray exponent cannot reach
// the renderer as a 300-digit number.
const MAX_AMOUNT = 1e12;
/** Money, in the document's currency. May be negative: an alternate can cost more. */
const money = z.number().min(-MAX_AMOUNT).max(MAX_AMOUNT);
/** A quantity: never negative, and not always whole (metres of cable). */
const quantity = z.number().min(0).max(1e9);
const count = z.number().int().min(0).max(1e9);
const percent = z.number().min(0).max(1000);
const fxRate = z.number().positive().max(1e6);

/** At least one item: a list the renderer needs something in. */
const nonEmpty = <T>(list: T[]): boolean => list.length > 0;
const NON_EMPTY = 'must hold at least one item';

// 'category': quoted as part of a whole cost head (packaging, overhead), not line by line.
export const CLIENT_REPORT_PRICE_BASES = [
  'quoted',
  'budgetary',
  'category',
  'none',
] as const;
export const CLIENT_REPORT_PHASES = ['A', 'B', 'C'] as const;

// Bounds a real BOM sits well inside: the one this was built for has 222 lines over 4 variants.
const MAX_VARIANTS = 8;
const MAX_LINES = 500;
const MAX_APPROVED_MPNS = 40;

// ── BOM analysis ────────────────────────────────────────────────────

const bomVariantSchema = completeObject({
  key,
  label: heading(200),
  sku: text(200).nullable(),
  pcba: text(200).nullable(),
  annualVolume: count,
});

const bomApprovedMpnSchema = completeObject({
  make: text(200).nullable(),
  mpn: text(200),
  // The make the line is bought as; the rest are approved alternatives.
  primary: z.boolean(),
  datasheetUrl: httpsUrl.nullable(),
  // Optional, so analyses published before photos existed still validate.
  imageUrl: partImage.nullable().optional(),
});

const bomLineSchema = completeObject({
  lineNo: count,
  category: text(200),
  subCategory: text(200).nullable(),
  partNo: text(200).nullable(),
  description: text(1000),
  approvedMpns: boundedArray(bomApprovedMpnSchema, MAX_APPROVED_MPNS).refine(
    nonEmpty,
    NON_EMPTY,
  ),
  // One per variant, in `variants` order.
  qtyPerVariant: boundedArray(quantity, MAX_VARIANTS),
  annualQty: quantity.nullable(),
  hsn: completeObject({
    code: text(20).nullable(),
    bcdPct: percent.nullable(),
    aidcPct: percent.nullable(),
    swsPct: percent.nullable(),
  }).nullable(),
  quoteStatus: text(200).nullable(),
  // Whether the price is a quote in hand, a budgetary estimate, part of a cost head's quote, or
  // there is none yet.
  priceBasis: z.enum(CLIENT_REPORT_PRICE_BASES),
  // The cost head a 'category' line is quoted in, e.g. "Packaging & Consumables". Optional, so
  // analyses published before it existed still validate.
  quotedIn: text(300).nullable().optional(),
  selected: completeObject({
    make: text(200).nullable(),
    mpn: text(200).nullable(),
    landedInr: money.nullable(),
    moq: quantity.nullable(),
    spq: quantity.nullable(),
    leadTimeWeeks: z.number().min(0).max(520).nullable(),
    datasheetUrl: httpsUrl.nullable(),
  }).nullable(),
  // One per variant, in `variants` order; null where the line has no price for it.
  costPerVariantInr: boundedArray(money.nullable(), MAX_VARIANTS),
  annualSpendInr: money.nullable(),
  alternate: completeObject({
    make: text(200).nullable(),
    mpn: text(200),
    compatibility: text(500).nullable(),
    confidence: text(100).nullable(),
    remarks: text(2000).nullable(),
    status: text(200).nullable(),
    landedInr: money.nullable(),
    savingPerUnitInr: money.nullable(),
    annualSavingInr: money.nullable(),
    datasheetUrl: httpsUrl.nullable(),
    imageUrl: partImage.nullable().optional(),
  }).nullable(),
});

const bomAnalysisObject = completeObject({
  schemaVersion: z.literal(1),
  // The day the analysis was made (YYYY-MM-DD).
  asOf: z.string().date(),
  currency: z.literal('INR'),
  // The rate the customer's INR/USD toggle converts at.
  fx: completeObject({ usdInr: fxRate }),
  variants: boundedArray(bomVariantSchema, MAX_VARIANTS).refine(nonEmpty, NON_EMPTY),
  summary: completeObject({
    lines: count,
    linesQuoted: count,
    coveragePct: z.number().min(0).max(100),
    approvedMpns: count,
    annualSpendInr: money,
    alternatesAnnualSavingInr: money,
    byCategory: boundedArray(
      completeObject({
        category: text(200),
        lines: count,
        annualSpendInr: money,
        // What covers a category with no line spend of its own: the cost head it is quoted in.
        quotedIn: text(300).nullable().optional(),
      }),
      30,
    ),
    topCostDrivers: boundedArray(
      completeObject({
        lineNo: count,
        description: text(1000),
        mpn: text(200).nullable(),
        annualSpendInr: money,
      }),
      20,
    ),
  }),
  lines: boundedArray(bomLineSchema, MAX_LINES),
});

type BomAnalysisShape = z.infer<typeof bomAnalysisObject>;

/** The renderer keys variants by `key` and lays every per-variant list under them by position, so
 *  a line one figure short would put each figure after the gap under the wrong variant. */
const checkBomAnalysis = (doc: BomAnalysisShape, ctx: z.RefinementCtx): void => {
  const seen = new Set<string>();
  doc.variants.forEach((variant, index) => {
    if (seen.has(variant.key)) {
      ctx.addIssue({
        code: 'custom',
        path: ['variants', index, 'key'],
        message: `key "${variant.key}" is used more than once`,
      });
    }
    seen.add(variant.key);
  });
  const variants = doc.variants.length;
  doc.lines.forEach((line, index) => {
    for (const field of ['qtyPerVariant', 'costPerVariantInr'] as const) {
      if (line[field].length !== variants) {
        ctx.addIssue({
          code: 'custom',
          path: ['lines', index, field],
          message: `holds ${line[field].length} values; expected ${variants}, one per variant`,
        });
      }
    }
  });
};

export const bomAnalysisV1Schema = bomAnalysisObject
  .superRefine(checkBomAnalysis)
  .openapi('BomAnalysisV1');

export type BomAnalysisV1 = z.infer<typeof bomAnalysisV1Schema>;

// ── VA/VE ───────────────────────────────────────────────────────────

const phase = z.enum(CLIENT_REPORT_PHASES);
const partRef = completeObject({ make: text(200), mpn: text(200) });

const vaveObject = completeObject({
  schemaVersion: z.literal(1),
  title: heading(300),
  subtitle: text(500).nullable(),
  kpis: boundedArray(completeObject({ value: text(100), label: text(300) }), 8),
  // A: at launch, B: after the pilot, C: long term.
  phases: boundedArray(
    completeObject({ key: phase, title: text(300), when: text(300), needs: text(2000) }),
    3,
  ),
  initiatives: boundedArray(
    completeObject({
      no: count,
      title: text(300),
      change: text(4000),
      benefit: text(4000),
      phase,
    }),
    30,
  ),
  bomAlternates: completeObject({
    title: text(300),
    boards: count,
    currency: z.literal('USD'),
    rows: boundedArray(
      completeObject({
        part: text(300),
        original: partRef,
        alternate: partRef,
        landedOriginal: money,
        landedAlternate: money,
        savingPerBoard: money,
        savingPerYear: money,
        validation: text(1000),
      }),
      20,
    ),
    total: completeObject({
      landedOriginal: money,
      landedAlternate: money,
      savingPerBoard: money,
      savingPerYear: money,
      reductionPct: z.number().min(-1000).max(100),
    }),
  }).nullable(),
  levers: boundedArray(text(1000), 12),
  roadmap: boundedArray(
    completeObject({ step: count, title: text(300), detail: text(2000) }),
    8,
  ),
});

type VaveShape = z.infer<typeof vaveObject>;

/** The phase legend filters the initiatives by phase, so each phase is described once. */
const checkVave = (doc: VaveShape, ctx: z.RefinementCtx): void => {
  const seen = new Set<string>();
  doc.phases.forEach((entry, index) => {
    if (seen.has(entry.key)) {
      ctx.addIssue({
        code: 'custom',
        path: ['phases', index, 'key'],
        message: `phase "${entry.key}" is described more than once`,
      });
    }
    seen.add(entry.key);
  });
};

export const vaveV1Schema = vaveObject.superRefine(checkVave).openapi('VaveV1');

export type VaveV1 = z.infer<typeof vaveV1Schema>;

/** Adds an issue at each entry whose `key` an earlier entry of the same list already holds: the
 *  renderer keys rows by it, and other lists refer to entries by it. */
const checkUniqueKeys = (
  entries: readonly { key: string }[],
  path: (string | number)[],
  ctx: z.RefinementCtx,
): void => {
  const seen = new Set<string>();
  entries.forEach((entry, index) => {
    if (seen.has(entry.key)) {
      ctx.addIssue({
        code: 'custom',
        path: [...path, index, 'key'],
        message: `key "${entry.key}" is used more than once`,
      });
    }
    seen.add(entry.key);
  });
};

// ── Costing ─────────────────────────────────────────────────────────

// Each part is rounded to the paisa on its own, so parts can drift from their rounded total by a
// few paise; more than a rupee apart, one of them is wrong.
const TOTAL_TOLERANCE_INR = 1;

const costingObject = completeObject({
  schemaVersion: z.literal(1),
  currency: z.literal('INR'),
  product: completeObject({
    name: heading(200),
    description: text(1000).nullable(),
    annualVolume: count,
    monthlyVolume: count.nullable(),
  }),
  // The unit price the tab leads with ("546", "at 10,000 a month") and the one it replaces.
  headline: completeObject({
    unitPriceInr: money,
    volumeLabel: text(100),
    previousUnitPriceInr: money.nullable(),
    previousLabel: text(200).nullable(),
  }),
  // Cost-wise: what one unit costs at one volume, by cost head.
  breakup: completeObject({
    title: heading(200),
    volumeLabel: text(100),
    totalInr: money,
    groups: boundedArray(
      completeObject({
        key,
        label: heading(200),
        note: text(500).nullable(),
        items: boundedArray(
          completeObject({
            key,
            label: heading(200),
            amountInr: money,
            note: text(500).nullable(),
          }),
          20,
        ).refine(nonEmpty, NON_EMPTY),
      }),
      10,
    ).refine(nonEmpty, NON_EMPTY),
  }),
  // Commodity-wise: the same unit by what is bought. Children only illustrate an item (its
  // largest lines, say), so they need not add up to it.
  commodities: completeObject({
    title: heading(200),
    basisNote: text(1000).nullable(),
    totalInr: money,
    items: boundedArray(
      completeObject({
        key,
        label: heading(200),
        amountInr: money,
        note: text(500).nullable(),
        children: boundedArray(
          completeObject({
            label: heading(200),
            amountInr: money,
            lines: count.nullable(),
            note: text(500).nullable(),
          }),
          40,
        ),
      }),
      20,
    ).refine(nonEmpty, NON_EMPTY),
  }),
  // The unit price at each volume: a curve needs two points.
  volumePricing: completeObject({
    title: heading(200),
    note: text(1000).nullable(),
    points: boundedArray(
      completeObject({ volume: count, unitPriceInr: money, label: text(100).nullable() }),
      12,
    ).refine((points) => points.length >= 2, 'must hold at least two points'),
  }),
  // From one unit price to another, step by step; each step's amount is what it saves.
  priceBridge: completeObject({
    title: heading(200),
    fromLabel: text(200),
    fromInr: money,
    toLabel: text(200),
    toInr: money,
    steps: boundedArray(
      completeObject({
        label: heading(200),
        amountInr: money,
        note: text(500).nullable(),
      }),
      12,
    ).refine(nonEmpty, NON_EMPTY),
  }).nullable(),
  volumeTimeline: completeObject({
    title: heading(200),
    note: text(1000).nullable(),
    points: boundedArray(
      completeObject({
        volume: count,
        leadTimeWeeks: z.number().min(0).max(520),
        label: text(100).nullable(),
      }),
      12,
    ).refine(nonEmpty, NON_EMPTY),
  }).nullable(),
  nre: completeObject({
    title: heading(200),
    totalInr: money,
    amortisedOverUnits: count.nullable(),
    items: boundedArray(
      completeObject({
        label: heading(200),
        amountInr: money,
        perUnitInr: money.nullable(),
        note: text(500).nullable(),
      }),
      30,
    ).refine(nonEmpty, NON_EMPTY),
  }).nullable(),
  notes: boundedArray(text(1000), 20),
});

type CostingShape = z.infer<typeof costingObject>;

const checkTotal = (
  total: number,
  parts: number[],
  path: (string | number)[],
  ctx: z.RefinementCtx,
): void => {
  const sum = parts.reduce((acc, part) => acc + part, 0);
  if (Math.abs(sum - total) > TOTAL_TOLERANCE_INR) {
    ctx.addIssue({
      code: 'custom',
      path,
      message: `is ${total} but its items sum to ${sum.toFixed(2)}; they must agree within ±${TOTAL_TOLERANCE_INR}`,
    });
  }
};

/** The tab shows each part as a share of its total, which only reads right when they agree, and
 *  draws the volume curve left to right. */
const checkCosting = (doc: CostingShape, ctx: z.RefinementCtx): void => {
  const { breakup, commodities, volumePricing } = doc;
  checkUniqueKeys(breakup.groups, ['breakup', 'groups'], ctx);
  breakup.groups.forEach((group, index) =>
    checkUniqueKeys(group.items, ['breakup', 'groups', index, 'items'], ctx),
  );
  checkTotal(
    breakup.totalInr,
    breakup.groups.flatMap((group) => group.items.map((item) => item.amountInr)),
    ['breakup', 'totalInr'],
    ctx,
  );
  checkUniqueKeys(commodities.items, ['commodities', 'items'], ctx);
  checkTotal(
    commodities.totalInr,
    commodities.items.map((item) => item.amountInr),
    ['commodities', 'totalInr'],
    ctx,
  );
  volumePricing.points.forEach((point, index) => {
    const previous = volumePricing.points[index - 1];
    if (previous && point.volume <= previous.volume) {
      ctx.addIssue({
        code: 'custom',
        path: ['volumePricing', 'points', index, 'volume'],
        message: `must be greater than the previous point's volume (${previous.volume})`,
      });
    }
  });
};

export const costingV1Schema = costingObject
  .superRefine(checkCosting)
  .openapi('CostingV1');

export type CostingV1 = z.infer<typeof costingV1Schema>;

// ── Market benchmark ────────────────────────────────────────────────

// Where a device's figures come from. T: a teardown of the device; S: its spec sheet.
export const CLIENT_REPORT_DEVICE_SOURCES = ['T', 'S'] as const;

const MAX_DEVICES = 16;

const benchmarkObject = completeObject({
  schemaVersion: z.literal(1),
  title: heading(300),
  subtitle: text(500).nullable(),
  preparedFor: text(200).nullable(),
  // The day the market was read (YYYY-MM-DD): prices and listings move.
  asOf: z.string().date(),
  summary: completeObject({
    intro: text(2000),
    observations: boundedArray(
      completeObject({ title: heading(300), detail: text(2000) }),
      12,
    ).refine(nonEmpty, NON_EMPTY),
  }),
  // How the evidence was gathered: each stream (teardown, spec sheets…) and what it captured.
  methodology: boundedArray(
    completeObject({ stream: heading(200), devices: text(500), captured: text(1000) }),
    4,
  ),
  confidenceNote: text(1000).nullable(),
  devices: boundedArray(
    completeObject({
      key,
      name: heading(200),
      origin: text(100),
      rating: text(50),
      energyMonitoring: text(100),
      tag: z.enum(CLIENT_REPORT_DEVICE_SOURCES),
      tier: text(100),
      imageUrl: partImage.nullable(),
    }),
    MAX_DEVICES,
  ).refine(nonEmpty, NON_EMPTY),
  // Parameters down, devices across. Values are text as researched: "Yes", "2.4 GHz", "—".
  comparisons: boundedArray(
    completeObject({
      key,
      title: heading(300),
      note: text(1000).nullable(),
      deviceKeys: boundedArray(key, MAX_DEVICES).refine(nonEmpty, NON_EMPTY),
      // One value per device, in `deviceKeys` order.
      rows: boundedArray(
        completeObject({
          parameter: heading(200),
          values: boundedArray(text(200), MAX_DEVICES),
        }),
        40,
      ).refine(nonEmpty, NON_EMPTY),
    }),
    6,
  ),
  // Each price twice: as the researcher wrote it ("₹1,299", "15-20%") for the table, and as a
  // number, where there is one, for the charts.
  pricing: completeObject({
    title: heading(300),
    note: text(1000).nullable(),
    rows: boundedArray(
      completeObject({
        device: heading(200),
        mrp: text(100),
        street: text(100),
        discount: text(100),
        channel: text(200),
        position: text(100),
        mrpInr: money.nullable(),
        streetMinInr: money.nullable(),
        streetMaxInr: money.nullable(),
      }),
      MAX_DEVICES,
    ).refine(nonEmpty, NON_EMPTY),
    tiers: boundedArray(
      completeObject({
        tier: heading(100),
        band: text(100),
        minInr: money.nullable(),
        maxInr: money.nullable(),
        examples: text(300),
        features: text(500),
      }),
      8,
    ),
  }).nullable(),
  bom: completeObject({
    buildUp: boundedArray(
      completeObject({
        subsystem: text(100),
        component: heading(300),
        costInr: text(50),
        minInr: money.nullable(),
        maxInr: money.nullable(),
        note: text(300).nullable(),
      }),
      40,
    ),
    byTier: boundedArray(
      completeObject({
        tier: heading(100),
        configuration: text(300),
        landedBomInr: text(50),
        minInr: money.nullable(),
        maxInr: money.nullable(),
        devices: text(300),
      }),
      8,
    ),
    bridge: completeObject({
      columns: boundedArray(heading(100), 4).refine(nonEmpty, NON_EMPTY),
      rows: boundedArray(
        completeObject({
          element: heading(200),
          values: boundedArray(text(50), 4),
          note: text(300).nullable(),
        }),
        20,
      ).refine(nonEmpty, NON_EMPTY),
    }).nullable(),
  }).nullable(),
  regulatory: boundedArray(
    completeObject({
      standard: heading(200),
      applicability: text(500),
      status: text(500),
    }),
    12,
  ),
  observations: boundedArray(
    completeObject({
      section: heading(200),
      points: boundedArray(text(1000), 12).refine(nonEmpty, NON_EMPTY),
    }),
    8,
  ),
  valueEngineering: boundedArray(
    completeObject({
      title: heading(300),
      points: boundedArray(text(1000), 12).refine(nonEmpty, NON_EMPTY),
    }),
    6,
  ),
  product: completeObject({
    name: heading(200),
    tagline: text(300).nullable(),
    features: boundedArray(text(200), 12),
    imageUrl: partImage.nullable(),
  }).nullable(),
  // The full report: a document the customer downloads from its Documents by this id.
  report: completeObject({
    documentId: z.string().uuid(),
    fileName: text(300),
  }).nullable(),
});

type BenchmarkShape = z.infer<typeof benchmarkObject>;

/** A comparison lays its values under its devices by position and names each device by key, so
 *  a row one value short, or a key no device holds, would put a figure under the wrong device. */
const checkBenchmark = (doc: BenchmarkShape, ctx: z.RefinementCtx): void => {
  checkUniqueKeys(doc.devices, ['devices'], ctx);
  checkUniqueKeys(doc.comparisons, ['comparisons'], ctx);
  const devices = new Set(doc.devices.map((device) => device.key));
  doc.comparisons.forEach((comparison, index) => {
    const listed = new Set<string>();
    comparison.deviceKeys.forEach((deviceKey, position) => {
      const path = ['comparisons', index, 'deviceKeys', position];
      if (!devices.has(deviceKey)) {
        ctx.addIssue({
          code: 'custom',
          path,
          message: `"${deviceKey}" is not the key of a device in devices`,
        });
      } else if (listed.has(deviceKey)) {
        ctx.addIssue({
          code: 'custom',
          path,
          message: `device "${deviceKey}" is listed more than once`,
        });
      }
      listed.add(deviceKey);
    });
    const columns = comparison.deviceKeys.length;
    comparison.rows.forEach((row, rowIndex) => {
      if (row.values.length !== columns) {
        ctx.addIssue({
          code: 'custom',
          path: ['comparisons', index, 'rows', rowIndex, 'values'],
          message: `holds ${row.values.length} values; expected ${columns}, one per device in deviceKeys`,
        });
      }
    });
  });
};

export const benchmarkV1Schema = benchmarkObject
  .superRefine(checkBenchmark)
  .openapi('BenchmarkV1');

export type BenchmarkV1 = z.infer<typeof benchmarkV1Schema>;

/** A report's document; which one is said by the report's `kind`. */
export const clientReportDataSchema = z
  .union([bomAnalysisV1Schema, vaveV1Schema, costingV1Schema, benchmarkV1Schema])
  .openapi('ClientReportData');

export type ClientReportData = z.infer<typeof clientReportDataSchema>;

// ── Requests ────────────────────────────────────────────────────────

export const clientReportKindSchema = z.enum(BOX_BUILD_CLIENT_REPORT_KINDS);

/**
 * Store a report whole and publish it: the first save creates it at revision 1, every later one
 * replaces it as revision + 1, and either way the customer reads it from now on. With
 * `expectedRevision`, only over that revision (409 BOXBUILD_CLIENT_REPORT_STALE otherwise), so a
 * save cannot overwrite one it never saw; left out, the save replaces whatever is stored.
 */
const saveReportSchema = <T extends z.ZodType>(data: T) =>
  z
    .object({
      title: heading(200),
      data,
      expectedRevision: z.number().int().min(1).optional(),
    })
    .strict();

export const saveBomAnalysisReportSchema = saveReportSchema(bomAnalysisV1Schema).openapi(
  'SaveBomAnalysisReport',
);
export const saveVaveReportSchema =
  saveReportSchema(vaveV1Schema).openapi('SaveVaveReport');
export const saveCostingReportSchema =
  saveReportSchema(costingV1Schema).openapi('SaveCostingReport');
export const saveBenchmarkReportSchema =
  saveReportSchema(benchmarkV1Schema).openapi('SaveBenchmarkReport');

export type SaveClientReportInput =
  | z.infer<typeof saveBomAnalysisReportSchema>
  | z.infer<typeof saveVaveReportSchema>
  | z.infer<typeof saveCostingReportSchema>
  | z.infer<typeof saveBenchmarkReportSchema>;

/** The save body each kind is validated against, chosen by the path's `:kind`. */
export const saveClientReportSchemas: Record<
  BoxBuildClientReportKind,
  z.ZodType<SaveClientReportInput>
> = {
  bom_analysis: saveBomAnalysisReportSchema,
  vave: saveVaveReportSchema,
  costing: saveCostingReportSchema,
  benchmark: saveBenchmarkReportSchema,
};

// ── Responses ───────────────────────────────────────────────────────

/** The vendor's report: the document as last saved, and whether the customer reads it. */
export const vendorClientReportSchema = z
  .object({
    id: z.string().uuid(),
    kind: clientReportKindSchema,
    title: z.string(),
    // Every save is a new revision, the one the next save sends back as `expectedRevision`.
    revision: z.number().int(),
    // When the current revision was published, and by whom; null once withdrawn.
    publishedAt: z.string().datetime().nullable(),
    publishedBy: z.object({ name: z.string().nullable() }).nullable(),
    // When it was last saved. Withdrawing does not move it.
    updatedAt: z.string().datetime(),
    // The kind's document: a `BomAnalysisV1`, `VaveV1`, `CostingV1` or `BenchmarkV1`.
    data: clientReportDataSchema,
  })
  .openapi('VendorClientReport');

export type VendorClientReport = z.infer<typeof vendorClientReportSchema>;

export const vendorClientReportListSchema = z
  .object({ reports: z.array(vendorClientReportSchema) })
  .openapi('VendorClientReportList');

export type VendorClientReportList = z.infer<typeof vendorClientReportListSchema>;

export const vendorClientReportResponseSchema = z
  .object({ report: vendorClientReportSchema })
  .openapi('VendorClientReportResponse');

export type VendorClientReportResponse = z.infer<typeof vendorClientReportResponseSchema>;

/** One vendor's PUBLISHED report, as the customer reads it. */
export const customerClientReportSchema = z
  .object({
    id: z.string().uuid(),
    kind: clientReportKindSchema,
    vendorOrg: z.object({ id: z.string().uuid(), name: z.string() }),
    title: z.string(),
    revision: z.number().int(),
    publishedAt: z.string().datetime(),
    // The kind's document: a `BomAnalysisV1`, `VaveV1`, `CostingV1` or `BenchmarkV1`.
    data: clientReportDataSchema,
  })
  .openapi('CustomerClientReport');

export type CustomerClientReport = z.infer<typeof customerClientReportSchema>;

export const customerClientReportListSchema = z
  .object({ reports: z.array(customerClientReportSchema) })
  .openapi('CustomerClientReportList');

export type CustomerClientReportList = z.infer<typeof customerClientReportListSchema>;
