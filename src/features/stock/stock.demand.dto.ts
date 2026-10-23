import type { BomType, RfqRecipientStatus } from '../../shared/constants/constants.js';
import { normalizeMpn } from '../../shared/helpers/helpers.js';
import { classifyBomHeader } from '../bom/bom.parser.js';
import type {
  BomFileRows,
  DemandLineRow,
  DemandProjectRow,
  MpnMatchRow,
} from './stock.demand.repository.js';
import type {
  DemandLine,
  DemandOverview,
  DemandPart,
  DemandStatus,
  DemandSummary,
  ProjectDemand,
  ProjectDemandType,
  UnreadBomFile,
} from './stock.demand.schema.js';
import type { ShippableStockRow } from './stock.repository.js';
import { holdStateOf } from './stock.reservation.dto.js';

/**
 * Row -> response mappers for stock demand. Pure: status, shortage and every roll-up are
 * arithmetic on rows already read, so they live here rather than in the service.
 */

// --- PCB assembly and box build: requirement lines out of a parsed BOM file ------------------

const tokensOf = (header: string): Set<string> =>
  new Set(
    header
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean),
  );

const hasAny = (tokens: Set<string>, words: string[]) =>
  words.some((word) => tokens.has(word));

/*
 * Which stored key is which. MPN and quantity are the parser's own call (`classifyBomHeader`),
 * so a column the upload recognised as the MPN is the one read here. The rest are only display
 * or a skip flag, so plain keyword matches are enough, checked after the MPN so "Manufacturer
 * Part Number" is never taken for the maker. First match wins for each role.
 */
const columnsOf = (keys: string[]) => {
  const pick = (test: (key: string) => boolean) => keys.find(test);
  const mpn = pick((key) => classifyBomHeader(key) === 'mpn');
  const quantity = pick((key) => classifyBomHeader(key) === 'quantity');
  const other = (key: string) => key !== mpn && key !== quantity;
  return {
    mpn,
    quantity,
    manufacturer: pick(
      (key) =>
        other(key) &&
        hasAny(tokensOf(key), ['manufacturer', 'mfr', 'mfg', 'make', 'maker', 'brand']),
    ),
    description: pick(
      (key) =>
        other(key) && hasAny(tokensOf(key), ['description', 'desc', 'comment', 'value']),
    ),
    designators: pick(
      (key) =>
        other(key) &&
        hasAny(tokensOf(key), [
          'designator',
          'designators',
          'reference',
          'references',
          'ref',
          'refdes',
        ]),
    ),
    dnp: pick((key) => hasAny(tokensOf(key), ['dnp', 'dni'])),
  };
};

const textOf = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text ? text : null;
};

/** "Do not place" in the words a BOM actually uses for it. */
const isDnp = (value: unknown): boolean =>
  ['yes', 'y', 'true', '1', 'dnp', 'dni', 'x'].includes(
    (textOf(value) ?? '').toLowerCase(),
  );

/*
 * Per-board quantity from a cell that may be a number or text ("1,000", "4 "). Anything that is
 * not a positive number is not a line to stock against. A fractional quantity rounds UP: demand
 * for half a part is still a part to have on the shelf.
 */
const quantityOf = (value: unknown): number | null => {
  const parsed = Number((textOf(value) ?? '').replace(/,/g, ''));
  return Number.isFinite(parsed) && parsed > 0 ? Math.ceil(parsed) : null;
};

/** One requirement line before matching: everything but the stock org's item. */
export type UnmatchedRequirement = Omit<
  DemandLineRow,
  'materialId' | 'materialCode' | 'materialName' | 'matchedBy'
>;

/**
 * A BOM file's rows as requirement lines.
 *
 * The rows come in two shapes, and one pass handles both: an assembly customer's edit
 * (`updated_bom`, keys `mpn` / `quantity` / `designator`...) and a raw parse (an assembly's
 * `extracted_bom`, or a box build attachment parsed on read, keyed by the file's own headers,
 * "MPN" / "Qty" / "Reference"...). The parser classifies either spelling.
 *
 * A row is skipped when it has no MPN, no positive quantity, or is marked do-not-place: none of
 * those is a part the build consumes. `positionOffset` numbers a project's lines on from the
 * files before this one, since a box build can name several.
 */
export const bomFileRequirementsFrom = (
  bom: BomFileRows,
  positionOffset = 0,
): UnmatchedRequirement[] => {
  if (!Array.isArray(bom.rows)) return [];
  const rows = bom.rows.filter(
    (row): row is Record<string, unknown> => typeof row === 'object' && row !== null,
  );
  const columns = columnsOf([...new Set(rows.flatMap((row) => Object.keys(row)))]);
  if (!columns.mpn || !columns.quantity) return [];

  return rows.flatMap((row, index): UnmatchedRequirement[] => {
    const mpn = textOf(row[columns.mpn as string]);
    const perUnitQty = quantityOf(row[columns.quantity as string]);
    if (!mpn || !perUnitQty) return [];
    if (columns.dnp && isDnp(row[columns.dnp])) return [];
    return [
      {
        projectId: bom.projectId,
        lineId: `${bom.bomFileId}:${index}`,
        position: positionOffset + index,
        materialKind: 'component',
        mpn,
        manufacturer: columns.manufacturer ? textOf(row[columns.manufacturer]) : null,
        description: columns.description ? textOf(row[columns.description]) : null,
        designators: columns.designators ? textOf(row[columns.designators]) : null,
        perUnitQty,
        buildQuantity: bom.buildQuantity,
      },
    ];
  });
};

/** Attach the stock org's matched item to each BOM-file line, by normalised MPN. */
export const withMpnMatches = (
  lines: UnmatchedRequirement[],
  matches: MpnMatchRow[],
): DemandLineRow[] => {
  const byKey = new Map(matches.map((match) => [match.mpnKey, match]));
  return lines.map((line) => {
    const match = byKey.get(normalizeMpn(line.mpn));
    return {
      ...line,
      materialId: match?.materialId ?? null,
      materialCode: match?.materialCode ?? null,
      materialName: match?.materialName ?? null,
      matchedBy: match ? (match.matchedByCatalog ? 'catalog' : 'mpn') : null,
    };
  });
};

// --- Box build: which attached files are its BOMs ---------------------------------------------

/** A file a box build names as a BOM, and how its sheet identifies a line. */
export type BoxBuildBomRef = { documentId: string; bomType: BomType };

const documentIdsIn = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.flatMap((ref) =>
        ref &&
        typeof ref === 'object' &&
        typeof (ref as { documentId?: unknown }).documentId === 'string'
          ? [(ref as { documentId: string }).documentId]
          : [],
      )
    : [];

/**
 * The BOM files in a box build's saved pairs, each file once.
 *
 * Electronics BOMs are what the build procures; the electro-mechanical one is read too, since its
 * connectors and switches carry part numbers and are stocked like any component (a row without
 * one is skipped, as in any BOM). The HYBRID customer half is left out: it lists what the
 * CUSTOMER supplies, which the vendor does not have to hold.
 */
export const boxBuildBomRefsFrom = (bomSets: unknown): BoxBuildBomRef[] => {
  if (!Array.isArray(bomSets)) return [];
  const refs = new Map<string, BoxBuildBomRef>();
  const add = (ids: string[], bomType: BomType) => {
    for (const documentId of ids) {
      if (!refs.has(documentId)) refs.set(documentId, { documentId, bomType });
    }
  };
  for (const set of bomSets) {
    if (!set || typeof set !== 'object') continue;
    const pair = set as Record<string, unknown>;
    add(documentIdsIn(pair.electronicBomFiles), 'electrical');
    add(documentIdsIn(pair.electroMechanicalBomFile), 'mechanical');
  }
  return [...refs.values()];
};

// --- Stock and roll-ups -----------------------------------------------------------------------

/** A project's live reservation of one item, as a line carries it. */
type LineReservation = {
  id: string;
  quantity: number;
  holdUntil: Date | null;
  note: string | null;
};

/**
 * A requirement line with its matched item's stock attached. `availableQty` here is the item's
 * whole usable stock; how much of it THIS project can count on is decided in `toDemandLine`,
 * once the reservations are known.
 */
type LineWithStock = DemandLineRow & {
  availableQty: number;
  reservedQty: number;
  pendingIqcQty: number;
  onHoldQty: number;
  expiredQty: number;
  // Soft reservations: held for every project together, and this line's project's own row.
  heldTotalQty: number;
  reservation: LineReservation | null;
  // What this project's reservations have already used: shipped against them.
  usedQty: number;
};

const NO_STOCK = { usable: 0, reserved: 0, quarantine: 0, onHold: 0, expired: 0 };

/**
 * Attach each line's stock. An item with no positions has no row in `stock`, which reads as zero
 * of everything, and a line with no item has nothing to attach.
 */
export const withStock = (
  lines: DemandLineRow[],
  stock: ShippableStockRow[],
): LineWithStock[] => {
  const byMaterial = new Map(stock.map((row) => [row.materialId, row]));
  return lines.map((line) => {
    const held = (line.materialId && byMaterial.get(line.materialId)) || NO_STOCK;
    return {
      ...line,
      availableQty: held.usable,
      reservedQty: held.reserved,
      pendingIqcQty: held.quarantine,
      onHoldQty: held.onHold,
      expiredQty: held.expired,
      heldTotalQty: 0,
      reservation: null,
      usedQty: 0,
    };
  });
};

/**
 * Attach the stock reservations: how much of each item is held in all, and the line's own
 * project's reservation of it.
 *
 * Keyed by item, not by line, because a reservation is of an item for a project: two lines of one
 * project that name the same part share the one reservation.
 */
export const withReservations = (
  lines: LineWithStock[],
  heldByMaterial: { materialId: string; reserved: number }[],
  live: (LineReservation & { projectId: string; materialId: string })[],
  used: { projectId: string; materialId: string; used: number }[] = [],
): LineWithStock[] => {
  const totals = new Map(heldByMaterial.map((row) => [row.materialId, row.reserved]));
  const byKey = new Map(live.map((row) => [`${row.projectId}:${row.materialId}`, row]));
  const usedByKey = new Map(
    used.map((row) => [`${row.projectId}:${row.materialId}`, row.used]),
  );
  return lines.map((line) => {
    if (!line.materialId) return line;
    const own = byKey.get(`${line.projectId}:${line.materialId}`);
    return {
      ...line,
      heldTotalQty: totals.get(line.materialId) ?? 0,
      usedQty: usedByKey.get(`${line.projectId}:${line.materialId}`) ?? 0,
      reservation: own
        ? { id: own.id, quantity: own.quantity, holdUntil: own.holdUntil, note: own.note }
        : null,
    };
  });
};

/**
 * What one project can count on of an item, given what is usable and who holds what.
 *
 * Its own reservation, plus whatever nobody holds — never more than is usable, because a
 * reservation made before a scrap or an expiry can promise stock that has since gone.
 */
const countsForProject = (row: LineWithStock) => {
  const usable = row.availableQty;
  const own = row.reservation?.quantity ?? 0;
  const free = Math.max(0, usable - row.heldTotalQty);
  return {
    free,
    own,
    others: row.heldTotalQty - own,
    available: Math.min(usable, free + own),
  };
};

/** Where a need stands against one item's usable and in-inspection stock. */
const statusOf = (
  hasMaterial: boolean,
  available: number,
  pendingIqc: number,
  required: number,
): DemandStatus => {
  if (!hasMaterial) return 'not_stocked';
  if (available >= required) return 'covered';
  // Only quarantine can still become usable; held and expired stock cannot close a gap by waiting.
  if (available + pendingIqc >= required) return 'covered_after_iqc';
  if (available + pendingIqc > 0) return 'partial';
  return 'out_of_stock';
};

const materialOf = (row: DemandLineRow): DemandLine['material'] =>
  row.materialId && row.materialCode && row.materialName && row.matchedBy
    ? {
        id: row.materialId,
        materialCode: row.materialCode,
        name: row.materialName,
        matchedBy: row.matchedBy,
      }
    : null;

const requiredOf = (row: DemandLineRow): number => row.perUnitQty * row.buildQuantity;

export const toDemandLine = (row: LineWithStock): DemandLine => {
  const requiredQty = requiredOf(row);
  const counts = countsForProject(row);
  return {
    lineId: row.lineId,
    position: row.position,
    materialKind: row.materialKind,
    mpn: row.mpn,
    manufacturer: row.manufacturer,
    description: row.description,
    designators: row.designators,
    quantityPerBoard: row.perUnitQty,
    requiredQty,
    material: materialOf(row),
    availableQty: counts.available,
    pendingIqcQty: row.pendingIqcQty,
    onHoldQty: row.onHoldQty,
    expiredQty: row.expiredQty,
    // Held elsewhere: soft reservations of other projects, plus any picked against a pile.
    reservedQty: row.reservedQty + counts.others,
    reservedForProjectQty: counts.own,
    usedForProjectQty: row.usedQty,
    freeQty: counts.free,
    reservation: row.reservation
      ? {
          ...row.reservation,
          holdUntil: row.reservation.holdUntil?.toISOString() ?? null,
          ...holdStateOf(row.reservation.holdUntil, new Date()),
        }
      : null,
    shortageQty: Math.max(0, requiredQty - counts.available),
    status: statusOf(
      Boolean(row.materialId),
      counts.available,
      row.pendingIqcQty,
      requiredQty,
    ),
  };
};

const percent = (part: number, whole: number): number =>
  whole === 0 ? 0 : Math.floor((part / whole) * 100);

/** The same roll-up for one project's lines and for the cross-project buy list. */
const summarize = (
  lines: Pick<DemandLine, 'status' | 'requiredQty' | 'availableQty'>[],
): DemandSummary => {
  const count = (status: DemandStatus) =>
    lines.filter((line) => line.status === status).length;
  const requiredUnits = lines.reduce((sum, line) => sum + line.requiredQty, 0);
  // Stock beyond a line's need covers nothing else, so each line contributes at most its own need.
  const coveredUnits = lines.reduce(
    (sum, line) => sum + Math.min(line.availableQty, line.requiredQty),
    0,
  );
  return {
    lineCount: lines.length,
    coveredCount: count('covered'),
    coveredAfterIqcCount: count('covered_after_iqc'),
    partialCount: count('partial'),
    outOfStockCount: count('out_of_stock'),
    notStockedCount: count('not_stocked'),
    requiredUnits,
    coveredUnits,
    coveragePercent: percent(coveredUnits, requiredUnits),
  };
};

export const toProjectDemand = (
  project: { projectId: string; projectType: string; buildQuantity: number },
  lines: DemandLine[],
  unreadFiles: UnreadBomFile[],
  reservationsLocked: boolean,
): ProjectDemand => ({
  projectId: project.projectId,
  reservationsLocked,
  projectType: project.projectType as ProjectDemandType,
  buildQuantity: project.buildQuantity,
  summary: summarize(lines),
  lines,
  unreadFiles,
});

/*
 * One part across every project. Keyed on the stock org's ITEM when a line matched one, so two
 * spellings of an MPN that resolve to the same item are one demand; an unmatched line has no item
 * to key on, so its kind and normalised MPN are the best identity there is.
 */
const partKeyOf = (row: DemandLineRow): string =>
  row.materialId
    ? `item:${row.materialId}`
    : `${row.materialKind}:${normalizeMpn(row.mpn)}`;

const toParts = (
  rows: LineWithStock[],
  projectNames: Map<string, string>,
): DemandPart[] => {
  const byKey = new Map<
    string,
    {
      first: LineWithStock;
      perProject: Map<string, number>;
      // Each included project's own reservation of the item, once per project.
      heldInside: Map<string, number>;
    }
  >();
  for (const row of rows) {
    const key = partKeyOf(row);
    const entry = byKey.get(key) ?? {
      first: row,
      perProject: new Map<string, number>(),
      heldInside: new Map<string, number>(),
    };
    entry.perProject.set(
      row.projectId,
      (entry.perProject.get(row.projectId) ?? 0) + requiredOf(row),
    );
    entry.heldInside.set(row.projectId, row.reservation?.quantity ?? 0);
    byKey.set(key, entry);
  }

  return (
    [...byKey.entries()]
      .map(([key, { first, perProject, heldInside }]): DemandPart => {
        const requiredQty = [...perProject.values()].reduce((sum, qty) => sum + qty, 0);
        /*
         * Stock is a property of the ITEM, identical on every row that matched it: read once.
         * Reservations between the projects listed here only move stock among them, so they do
         * not shrink it; what other projects hold does.
         */
        const heldOutside =
          first.heldTotalQty -
          [...heldInside.values()].reduce((sum, qty) => sum + qty, 0);
        const availableQty = Math.max(0, first.availableQty - heldOutside);
        return {
          key,
          materialKind: first.materialKind,
          mpn: first.mpn,
          manufacturer: first.manufacturer,
          material: materialOf(first),
          requiredQty,
          availableQty,
          pendingIqcQty: first.pendingIqcQty,
          onHoldQty: first.onHoldQty,
          expiredQty: first.expiredQty,
          shortageQty: Math.max(0, requiredQty - availableQty),
          status: statusOf(
            Boolean(first.materialId),
            availableQty,
            first.pendingIqcQty,
            requiredQty,
          ),
          projects: [...perProject.entries()]
            .map(([projectId, qty]) => ({
              projectId,
              name: projectNames.get(projectId) ?? 'Project',
              requiredQty: qty,
            }))
            .sort((a, b) => b.requiredQty - a.requiredQty),
        };
      })
      // Biggest gap first: the buy list is read top-down.
      .sort((a, b) => b.shortageQty - a.shortageQty || a.mpn.localeCompare(b.mpn))
  );
};

/** One page of a list that was built whole, with the whole's size. */
const pageOf = <T>(items: T[], limit: number, offset: number) => ({
  items: items.slice(offset, offset + limit),
  pagination: { total: items.length, limit, offset },
});

/*
 * Both lists are built in full and only then cut to a page: `totals` must describe everything
 * the status filter includes, and a part's need is a sum across projects, so neither can be
 * computed from one page of rows.
 */
export const toDemandOverview = (
  projects: DemandProjectRow[],
  rows: LineWithStock[],
  page: {
    projectsLimit: number;
    projectsOffset: number;
    partsLimit: number;
    partsOffset: number;
  },
): DemandOverview => {
  const linesByProject = new Map<string, DemandLine[]>();
  for (const row of rows) {
    const bucket = linesByProject.get(row.projectId) ?? [];
    bucket.push(toDemandLine(row));
    linesByProject.set(row.projectId, bucket);
  }

  const parts = toParts(rows, new Map(projects.map((p) => [p.projectId, p.name])));
  const partSummary = summarize(parts);

  return {
    totals: {
      projectCount: projects.length,
      partCount: parts.length,
      partsToBuyCount: parts.filter((part) => part.shortageQty > 0).length,
      notStockedPartCount: partSummary.notStockedCount,
      requiredUnits: partSummary.requiredUnits,
      coveredUnits: partSummary.coveredUnits,
      shortUnits: partSummary.requiredUnits - partSummary.coveredUnits,
      coveragePercent: partSummary.coveragePercent,
    },
    projects: pageOf(
      projects.map((project) => {
        const summary = summarize(linesByProject.get(project.projectId) ?? []);
        return {
          projectId: project.projectId,
          projectType: project.projectType as ProjectDemandType,
          name: project.name,
          customerName: project.customerName,
          rfqStatus: project.rfqStatus as RfqRecipientStatus,
          sharedAt: project.sharedAt.toISOString(),
          buildQuantity: project.buildQuantity,
          summary,
          shortUnits: summary.requiredUnits - summary.coveredUnits,
        };
      }),
      page.projectsLimit,
      page.projectsOffset,
    ),
    parts: pageOf(parts, page.partsLimit, page.partsOffset),
  };
};
