import {
  MATERIAL_ITEM_TYPES,
  RFQ_RECIPIENT_STATUSES,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';

/**
 * Project demand: what the projects shared with a vendor NEED, held against what that vendor
 * HAS on its own shelf.
 *
 * Deliberately not a component-sourcing feature. A project's requirement comes from whatever its
 * type specifies (a sourcing BOM today; an assembly BOM, a fab order's boards or a box build's
 * parts later), and the material it asks for can be a component, a board or an enclosure. Each
 * type contributes requirement LINES through its own source (see the repository); everything
 * after that point — matching, stock, shortage — is type-blind.
 *
 * Read-only and advisory: it tells a supplier where they stand before they price. Nothing is
 * reserved or allocated by reading it.
 */

/**
 * The project types that have a requirement source today, each read its own way:
 *
 *   component_sourcing  the BOM's table rows (`bom_line_items`)
 *   pcb_assembly        the latest uploaded BOM file's parsed rows (`bom_files`)
 *
 * A type not listed appears nowhere here: box build's BOMs are unparsed attachments and a fab
 * order is a custom board with no part number, so neither has lines to read yet. Adding one is
 * a repository read, a line mapper, and an entry here.
 */
export const PROJECT_DEMAND_TYPES = ['component_sourcing', 'pcb_assembly'] as const;
export type ProjectDemandType = (typeof PROJECT_DEMAND_TYPES)[number];

/**
 * Where a line stands, from best to worst. Decided from USABLE stock only:
 *
 *   covered            enough quality-cleared stock on the shelf now
 *   covered_after_iqc  short now, but stock still in inspection would close the gap if it passes
 *   partial            some usable or incoming stock, not enough
 *   out_of_stock       the part is in the item master with nothing usable against it
 *   not_stocked        no item in this vendor's inventory matches the line at all
 */
export const DEMAND_STATUSES = [
  'covered',
  'covered_after_iqc',
  'partial',
  'out_of_stock',
  'not_stocked',
] as const;
export type DemandStatus = (typeof DEMAND_STATUSES)[number];

const matchedMaterialSchema = z
  .object({
    id: z.string().uuid(),
    materialCode: z.string(),
    name: z.string(),
    /** How it matched: the same catalog component, or the same MPN ignoring case and spacing. */
    matchedBy: z.enum(['catalog', 'mpn']),
  })
  .nullable();

export const demandLineSchema = z
  .object({
    /**
     * Stable within a read, not a row id you can act on: a sourcing line's own uuid, or for an
     * assembly (whose BOM is a parsed file, not rows) the file id and the row's index in it.
     */
    lineId: z.string(),
    position: z.number().int(),
    /** What KIND of material the line asks for. Matching never crosses kinds. */
    materialKind: z.enum(MATERIAL_ITEM_TYPES),
    mpn: z.string(),
    manufacturer: z.string().nullable(),
    description: z.string().nullable(),
    designators: z.string().nullable(),
    /** As the specification states it: per board (or per unit built). */
    quantityPerBoard: z.number().int(),
    /** What the project needs in total: per board × the project's build quantity. */
    requiredQty: z.number().int(),
    /** The vendor's item this line matched, or null when nothing in its inventory does. */
    material: matchedMaterialSchema,
    /** Quality-cleared, in date, not blocked, and not already reserved. The only usable figure. */
    availableQty: z.number().int(),
    /** Received but still in quarantine, waiting on IQC. */
    pendingIqcQty: z.number().int(),
    /** On hold or rejected: physically present, not shippable. */
    onHoldQty: z.number().int(),
    /** Cleared once, but its lot is past expiry. */
    expiredQty: z.number().int(),
    /** Cleared and in date, but already promised elsewhere. */
    reservedQty: z.number().int(),
    /** requiredQty − availableQty, never below zero. */
    shortageQty: z.number().int(),
    status: z.enum(DEMAND_STATUSES),
  })
  .openapi('StockDemandLine');

const demandSummarySchema = z.object({
  lineCount: z.number().int(),
  coveredCount: z.number().int(),
  coveredAfterIqcCount: z.number().int(),
  partialCount: z.number().int(),
  outOfStockCount: z.number().int(),
  notStockedCount: z.number().int(),
  /** Units across every line, and how many of them usable stock covers today. */
  requiredUnits: z.number().int(),
  coveredUnits: z.number().int(),
  /** coveredUnits / requiredUnits, 0-100, rounded down so "100" means genuinely complete. */
  coveragePercent: z.number().int(),
});

/** One project, line by line. */
export const projectDemandSchema = z
  .object({
    projectId: z.string().uuid(),
    projectType: z.enum(PROJECT_DEMAND_TYPES),
    /** How many boards (or units) the requirement is multiplied by. */
    buildQuantity: z.number().int(),
    summary: demandSummarySchema,
    lines: z.array(demandLineSchema),
  })
  .openapi('StockDemand');

// --- Across every shared project -------------------------------------------------------------

/** Which shares to include. Absent means all three. */
/*
 * One page size and offset per list, because the two lists are read independently: a screen
 * paging the buy list must not move the project list under it. Coerced because query values
 * arrive as strings; bounded like every other list in the API.
 */
const pageLimit = z.coerce.number().int().min(1).max(100).default(20);
const pageOffset = z.coerce.number().int().min(0).default(0);

export const demandOverviewQuerySchema = z.object({
  status: z
    .union([z.enum(RFQ_RECIPIENT_STATUSES), z.array(z.enum(RFQ_RECIPIENT_STATUSES))])
    .optional()
    .transform((value) =>
      value === undefined ? null : Array.isArray(value) ? value : [value],
    ),
  projectsLimit: pageLimit,
  projectsOffset: pageOffset,
  partsLimit: pageLimit,
  partsOffset: pageOffset,
});

/**
 * One project's coverage, as if the whole shelf were its own. That is the right reading for "can
 * I take THIS job", and the wrong one for "what must I buy overall", which is what `parts` is for.
 */
export const demandProjectSchema = z
  .object({
    projectId: z.string().uuid(),
    projectType: z.enum(PROJECT_DEMAND_TYPES),
    name: z.string(),
    customerName: z.string(),
    rfqStatus: z.enum(RFQ_RECIPIENT_STATUSES),
    sharedAt: z.string().datetime(),
    buildQuantity: z.number().int(),
    summary: demandSummarySchema,
    /** Pieces this project alone would still need bought. */
    shortUnits: z.number().int(),
  })
  .openapi('StockDemandProject');

/**
 * One part, its demand summed across every included project and held against stock counted ONCE.
 * Two projects cannot both claim the same reel, so this is the honest buy list.
 */
export const demandPartSchema = z
  .object({
    /** The vendor's item id when matched, else kind + normalised MPN. Stable across reads. */
    key: z.string(),
    materialKind: z.enum(MATERIAL_ITEM_TYPES),
    mpn: z.string(),
    manufacturer: z.string().nullable(),
    material: matchedMaterialSchema,
    requiredQty: z.number().int(),
    availableQty: z.number().int(),
    pendingIqcQty: z.number().int(),
    onHoldQty: z.number().int(),
    expiredQty: z.number().int(),
    shortageQty: z.number().int(),
    status: z.enum(DEMAND_STATUSES),
    /** Every project that asks for it, with how much. */
    projects: z.array(
      z.object({
        projectId: z.string().uuid(),
        name: z.string(),
        requiredQty: z.number().int(),
      }),
    ),
  })
  .openapi('StockDemandPart');

const paginationSchema = z.object({
  total: z.number().int(),
  limit: z.number().int(),
  offset: z.number().int(),
});

export const demandOverviewSchema = z
  .object({
    totals: z.object({
      projectCount: z.number().int(),
      partCount: z.number().int(),
      /** Parts with anything left to buy once shared stock is counted once. */
      partsToBuyCount: z.number().int(),
      notStockedPartCount: z.number().int(),
      requiredUnits: z.number().int(),
      coveredUnits: z.number().int(),
      shortUnits: z.number().int(),
      coveragePercent: z.number().int(),
    }),
    /*
     * Each list is one page of its whole. `totals` above always describes EVERYTHING the status
     * filter includes, not the page: the buy list is summed across every project before it is
     * cut, since a part's need spans projects.
     */
    projects: z.object({
      items: z.array(demandProjectSchema),
      pagination: paginationSchema,
    }),
    parts: z.object({
      items: z.array(demandPartSchema),
      pagination: paginationSchema,
    }),
  })
  .openapi('StockDemandOverview');

export type DemandLine = z.infer<typeof demandLineSchema>;
export type DemandSummary = z.infer<typeof demandSummarySchema>;
export type ProjectDemand = z.infer<typeof projectDemandSchema>;
export type DemandOverviewQuery = z.infer<typeof demandOverviewQuerySchema>;
export type DemandOverview = z.infer<typeof demandOverviewSchema>;
export type DemandPart = z.infer<typeof demandPartSchema>;
