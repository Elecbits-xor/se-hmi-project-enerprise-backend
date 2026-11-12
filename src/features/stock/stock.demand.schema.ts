import {
  MATERIAL_ITEM_TYPES,
  RFQ_RECIPIENT_STATUSES,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';

/**
 * Project demand: what a project NEEDS, held against what is on the shelf — a project shared with
 * a vendor as an RFQ, against the vendor's own stock. Vendor-only: the customer creates the
 * project, so it has nothing to check its own stock against.
 *
 * Deliberately not a component-sourcing feature. A project's requirement comes from whatever its
 * type specifies, and the material it asks for can be a component, a board or an enclosure. Each
 * type contributes requirement LINES through its own source (see the repository); everything
 * after that point — matching, stock, shortage — is type-blind, and so is the reader.
 *
 * Read-only and advisory: it tells a supplier where they stand before they price. Nothing is
 * reserved or allocated by reading it.
 */

/**
 * The project types that have a requirement source, each read its own way:
 *
 *   component_sourcing  the BOM's table rows (`bom_line_items`)
 *   pcb_assembly        the latest uploaded BOM file's parsed rows (`bom_files`)
 *   boxbuild            the BOM files attached to its Component Sourcing stage, parsed on read
 *
 * A type not listed appears nowhere here. PCB fabrication is left out on purpose: a fab order
 * is a custom board made to order, not something held on a shelf. Adding a type is a repository
 * read, a line mapper, and an entry here.
 */
export const PROJECT_DEMAND_TYPES = [
  'component_sourcing',
  'pcb_assembly',
  'boxbuild',
] as const;
export type ProjectDemandType = (typeof PROJECT_DEMAND_TYPES)[number];

/**
 * How a line found its item: the same catalog component, or the same MPN ignoring case and
 * spacing.
 */
export const DEMAND_MATCHED_BY = ['catalog', 'mpn'] as const;
export type DemandMatchedBy = (typeof DEMAND_MATCHED_BY)[number];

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
    matchedBy: z.enum(DEMAND_MATCHED_BY),
  })
  .nullable();

export const demandLineSchema = z
  .object({
    /**
     * Stable within a read, not a row id you can act on: a sourcing line's own uuid; for an
     * assembly or box build (whose BOM is a file, not rows) the file id and the row's index in it.
     */
    lineId: z.string(),
    position: z.number().int(),
    /** What KIND of material the line asks for. Matching never crosses kinds. */
    materialKind: z.enum(MATERIAL_ITEM_TYPES),
    /** The part number as the specification gives it. */
    mpn: z.string(),
    manufacturer: z.string().nullable(),
    description: z.string().nullable(),
    designators: z.string().nullable(),
    /** As the specification states it: per board (or per unit built). */
    quantityPerBoard: z.number().int(),
    /** What the project needs in total: per board × the project's build quantity. */
    requiredQty: z.number().int(),
    /** The item this line matched in the stock org's inventory, or null when nothing does. */
    material: matchedMaterialSchema,
    /**
     * What THIS project can count on: the stock held for it plus the stock nobody holds, never
     * more than is usable. Quality-cleared, in date and not blocked. The figure status and
     * shortage are decided from.
     */
    availableQty: z.number().int(),
    /** Received but still in quarantine, waiting on IQC. */
    pendingIqcQty: z.number().int(),
    /** On hold or rejected: physically present, not shippable. */
    onHoldQty: z.number().int(),
    /** Cleared once, but its lot is past expiry. */
    expiredQty: z.number().int(),
    /** Cleared and in date, but held for other projects. */
    reservedQty: z.number().int(),
    /** Held for this project by its stock reservation. */
    reservedForProjectQty: z.number().int(),
    /** Already used by this project: reserved stock that shipped to it. */
    usedForProjectQty: z.number().int(),
    /** Usable stock no project holds: what a new reservation could still take. */
    freeQty: z.number().int(),
    /** This project's live reservation of the item, or null. One per item, shared by its lines. */
    reservation: z
      .object({
        id: z.string().uuid(),
        quantity: z.number().int(),
        /** When the hold ends: the end of the picked day in India. */
        holdUntil: z.string().datetime().nullable(),
        /** The hold date is behind today: the nightly expiry will release it. */
        holdPassed: z.boolean(),
        /** Days left until the hold date (0 = the last day held); null with no hold date. */
        expiresInDays: z.number().int().nullable(),
        note: z.string().nullable(),
      })
      .nullable(),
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
    /**
     * The customer accepted this vendor's quote and its order is still live: the project's
     * reservations are fixed, so nothing can be reserved, changed or released on this screen.
     */
    reservationsLocked: z.boolean(),
    /** How many boards (or units) the requirement is multiplied by. */
    buildQuantity: z.number().int(),
    summary: demandSummarySchema,
    lines: z.array(demandLineSchema),
    /**
     * BOM files the project names that could not be read (a box build attachment that is not a
     * .csv/.xlsx BOM, or could not be fetched). Their lines are missing from `lines`, so a screen
     * should say so rather than show the coverage as complete.
     */
    unreadFiles: z.array(
      z.object({
        documentId: z.string().uuid(),
        filename: z.string(),
        reason: z.string(),
      }),
    ),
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
export type UnreadBomFile = ProjectDemand['unreadFiles'][number];
export type DemandSummary = z.infer<typeof demandSummarySchema>;
export type ProjectDemand = z.infer<typeof projectDemandSchema>;
export type DemandOverviewQuery = z.infer<typeof demandOverviewQuerySchema>;
export type DemandOverview = z.infer<typeof demandOverviewSchema>;
export type DemandPart = z.infer<typeof demandPartSchema>;
