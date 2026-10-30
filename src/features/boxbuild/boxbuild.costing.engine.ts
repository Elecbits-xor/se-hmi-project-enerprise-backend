/**
 * Box build costing engine: the price build-up of the Elecbits box-build quote template
 * (SE_ET6G2_7in_PRO_BoxBuild_Quote_Y1.xlsx), as one pure function of the sheet's inputs.
 *
 * Every figure the workbook derives is derived here, by the same rule, in the same order, so a
 * sheet priced in the portal matches the spreadsheet it was built from to the cent. The cell each
 * figure mirrors is named beside it (`Summary!C41`), which is what the checking stage shows a
 * reviewer next to the number.
 *
 * Pure on purpose: no I/O, no rounding, no currency formatting. The server runs it to store and
 * check a sheet, and the browser runs the identical copy to recalculate as the preparer types,
 * so the two can never disagree about what a sheet adds up to. Rounding happens once, where a
 * figure leaves for the customer's quote.
 *
 * Amounts are USD unless the name ends in `Inr`. The rate card is in rupees (as the template's
 * is) and is divided by the FX rate where it joins the USD build-up.
 */

// ── Inputs ──────────────────────────────────────────────────────────

export type CostingSectionKey = 'pcba' | 'boxBuild';

/**
 * How firm a line's price is. The template keys three totals off its status text ("Estimate…",
 * "Budgetary…", "TBQ - SE…"); this is that text reduced to what the formulas read.
 * `passThrough` is the template's "TBQ - SE to advise": carried at the customer's figure (usually
 * zero) and billed at actual.
 */
export type CostingPriceStatus = 'priced' | 'estimate' | 'budgetary' | 'passThrough';

export type CostingBomLine = {
  id: string;
  section: CostingSectionKey;
  lineNo: string;
  partNo: string;
  description: string;
  // Free text, but three values drive totals: PCB, Memory and Packaging (case-insensitive).
  category: string;
  package: string;
  // SMT, THT, Mech or Pack.
  mount: string;
  qtyPerUnit: number;
  make: string;
  mpn: string;
  refDes: string;
  padsPerPart: number;
  pinsPerPart: number;
  unitPriceUsd: number;
  priceBreak: string;
  priceSource: string;
  priceStatus: CostingPriceStatus;
  // The template's status wording, kept for the reader ("Priced - distributor").
  statusLabel: string;
  // 0.02 = 2%.
  attritionPct: number;
  notes: string;
  // True for the bare-board line: its unit price is the PCB calculator's, not typed.
  isBarePcb: boolean;
};

export type CostingStation = {
  id: string;
  name: string;
  mode: string;
  cycleTimeSec: number;
  timeBasis: string;
  operators: number;
  costType: 'labour' | 'test';
  operations: string;
  equipment: string;
  controls: string;
  source: string;
};

export type CostingNreLine = {
  id: string;
  item: string;
  amountUsd: number;
  status: string;
  basis: string;
};

export type CostingCostDownTier = 't0' | 't1' | 't2' | 'memory' | 'memoryAlt';

export type CostingCostDownProposal = {
  id: string;
  code: string;
  tier: CostingCostDownTier;
  // For tier 1, what the saving rests on; the tier is split by it. Others read "approved".
  confidence: 'approved' | 'high' | 'medium' | 'low';
  partNo: string;
  refDes: string;
  // The BOM line whose quantity and current price this proposal replaces, if it is one line.
  bomLineId: string | null;
  // A proposal that improves on another one (a new alternate for a part tier 0 already swapped)
  // saves against that proposal's price, not the BOM's, so the two savings do not overlap.
  basedOnProposalId: string | null;
  // A material saving reaches the price through the landed-cost and overhead adders and profit; a
  // conversion saving (a rate-card item) through profit alone, as the build-up charges them.
  savingKind: 'material' | 'conversion';
  currentPart: string;
  proposedPart: string;
  // Used only when `bomLineId` is null (a proposal spanning several lines).
  qtyPerUnit: number;
  currentUnitUsd: number;
  proposedUnitUsd: number;
  onApprovedList: string;
  verification: string;
  openPoints: string;
  priceEvidence: string;
};

export type CostingOpenItem = {
  id: string;
  item: string;
  type: string;
  priceImpact: string;
  action: string;
};

export type CostingInputs = {
  // Commercial
  volume: number;
  purchaseLot: number;
  fxInrPerUsd: number;
  landedCostPct: number;
  materialOverheadPct: number;
  profitPct: number;
  // Rate card, ₹
  smtPerPadInr: number;
  bgaPerDeviceInr: number;
  doubleSidedPerBoardInr: number;
  thtPerPinInr: number;
  aoiXrayPerBoardInr: number;
  programmingTestPerBoardInr: number;
  depanelPerBoardInr: number;
  labourPerMinuteInr: number;
  testStationPerMinuteInr: number;
  agingPerUnitInr: number;
  // Bare PCB
  pcbLayers: number;
  pcbLengthMm: number;
  pcbWidthMm: number;
  pcbPanelLossPct: number;
  pcbPricePerM2Usd: number;
};

export type CostingSheetData = {
  inputs: CostingInputs;
  bomLines: CostingBomLine[];
  stations: CostingStation[];
  nreLines: CostingNreLine[];
  costDown: CostingCostDownProposal[];
  openItems: CostingOpenItem[];
};

// ── Outputs ─────────────────────────────────────────────────────────

export type CostingLineResult = {
  id: string;
  unitPriceUsd: number;
  padsTotal: number;
  pinsTotal: number;
  extUsd: number;
  extInr: number;
  shareOfMaterial: number;
};

export type CostingSummary = {
  pcbUnitPriceUsd: number; // Summary!C31
  // A. PCBA
  pcbaComponentsUsd: number; // C36
  pcbaEstimatesUsd: number; // C37
  pcbaMemoryUsd: number; // C38
  barePcbUsd: number; // C39
  pcbaOverheadUsd: number; // C40
  pcbaMaterialUsd: number; // C41
  smtPlacementUsd: number; // C42
  bgaAdderUsd: number; // C43
  doubleSidedUsd: number; // C44
  thtSolderingUsd: number; // C45
  aoiXrayUsd: number; // C46
  programmingTestUsd: number; // C47
  depanelUsd: number; // C48
  pcbaConversionUsd: number; // C49
  pcbaCostUsd: number; // C50
  // B. Box build
  boxPartsUsd: number; // C53
  boxBudgetaryUsd: number; // C54
  boxPackagingUsd: number; // C55
  boxPassThroughUsd: number; // C56
  boxOverheadUsd: number; // C57
  boxMaterialUsd: number; // C58
  assemblyLabourUsd: number; // C59
  testStationsUsd: number; // C60
  agingUsd: number; // C61
  boxConversionUsd: number; // C62
  // C. Total
  totalCostUsd: number; // C65
  profitUsd: number; // C66
  unitPriceUsd: number; // C67
  tbqAtBudgetaryUsd: number; // C68
  unitPriceExMemoryUsd: number; // C69
  pcbaOnlyPriceUsd: number; // C70
  contractValueUsd: number; // C71
  materialShareOfPrice: number; // C73
  priceAfterAllCostDownUsd: number; // C74
  nreTotalUsd: number; // C102
};

export type CostingConversionCounts = {
  smtPads: number; // Conversion!C6
  bgaBalls: number; // C7
  chipPads0402or0201: number; // C8
  thtPins: number; // C9
  smtPlacements: number; // C10
  thtParts: number; // C11
  bgaDevices: number; // C12
  uniquePcbaLines: number; // C13
  labourMinutes: number; // D102
  testMinutes: number; // D103
  padsByPackage: { package: string; parts: number; padsTotal: number }[];
};

export type CostingCostDownStep = {
  key: 'quote' | 't0' | 't1High' | 't1Medium' | 't1Low' | 't2' | 'memory' | 'all' | 'memoryAlt';
  proposals: number;
  materialSavingUsd: number;
  priceImpactUsd: number;
  priceAfterUsd: number;
  cutVsQuote: number;
};

export type CostingResult = {
  lines: CostingLineResult[];
  materialPcbaUsd: number; // Costed BOM!U185
  materialBoxBuildUsd: number; // U186
  materialTotalUsd: number; // U187
  conversion: CostingConversionCounts;
  summary: CostingSummary;
  costDown: {
    steps: CostingCostDownStep[];
    proposals: { id: string; qtyPerUnit: number; currentUnitUsd: number; materialSavingUsd: number; priceImpactUsd: number }[];
  };
  topDrivers: { id: string; extUsd: number; share: number; cumulativeShare: number }[];
};

// ── Engine ──────────────────────────────────────────────────────────

const lower = (value: string) => value.trim().toLowerCase();
const isCategory = (line: CostingBomLine, category: string) => lower(line.category) === category;
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
const safeDivide = (numerator: number, denominator: number) =>
  denominator === 0 ? 0 : numerator / denominator;

export const TOP_DRIVER_COUNT = 20;

export const calculateCosting = (sheet: CostingSheetData): CostingResult => {
  const { inputs } = sheet;
  const fx = inputs.fxInrPerUsd;
  // The uplift a material line carries before profit: landed-cost adder, then overhead on top.
  const materialUplift = (1 + inputs.landedCostPct) * (1 + inputs.materialOverheadPct) - 1;
  // A material saving carried through to the price: both adders, then profit.
  const toPrice = (1 + inputs.landedCostPct) * (1 + inputs.materialOverheadPct) * (1 + inputs.profitPct);
  // Rupee rate-card amounts join the USD build-up at the sheet's FX rate.
  const inrToUsd = (inr: number) => safeDivide(inr, fx);

  // Summary!C31: board area x $/m², plus the panel it is cut from.
  const pcbUnitPriceUsd =
    ((inputs.pcbLengthMm * inputs.pcbWidthMm) / 1_000_000) *
    inputs.pcbPricePerM2Usd *
    (1 + inputs.pcbPanelLossPct);

  // Costed BOM columns N, O, U: pads, pins and the extended cost with attrition.
  const priced = sheet.bomLines.map((line) => {
    const unitPriceUsd = line.isBarePcb ? pcbUnitPriceUsd : line.unitPriceUsd;
    return {
      line,
      unitPriceUsd,
      padsTotal: line.qtyPerUnit * line.padsPerPart,
      pinsTotal: line.qtyPerUnit * line.pinsPerPart,
      extUsd: line.qtyPerUnit * unitPriceUsd * (1 + line.attritionPct),
    };
  });
  const pcba = priced.filter(({ line }) => line.section === 'pcba');
  const box = priced.filter(({ line }) => line.section === 'boxBuild');
  const extOf = (rows: typeof priced) => sum(rows.map((row) => row.extUsd));

  const materialPcbaUsd = extOf(pcba);
  const materialBoxBuildUsd = extOf(box);
  const materialTotalUsd = materialPcbaUsd + materialBoxBuildUsd;

  // Conversion sheet: the rate-card quantities, counted from the PCBA section.
  const isBga = (row: (typeof priced)[number]) => lower(row.line.package).includes('bga');
  const smtPads = sum(pcba.map((row) => row.padsTotal));
  const thtPins = sum(pcba.map((row) => row.pinsTotal));
  const bgaDevices = pcba.filter(isBga).length;
  const packages = new Map<string, { parts: number; padsTotal: number }>();
  for (const row of pcba) {
    if (lower(row.line.mount) !== 'smt' || !row.line.package.trim()) continue;
    const entry = packages.get(row.line.package) ?? { parts: 0, padsTotal: 0 };
    entry.parts += row.line.qtyPerUnit;
    entry.padsTotal += row.padsTotal;
    packages.set(row.line.package, entry);
  }
  // Conversion!D102/D103: labour minutes count every operator; a test station bills its time once.
  const labourMinutes =
    sum(
      sheet.stations
        .filter((station) => station.costType === 'labour')
        .map((station) => station.cycleTimeSec * station.operators),
    ) / 60;
  const testMinutes =
    sum(sheet.stations.filter((station) => station.costType === 'test').map((s) => s.cycleTimeSec)) /
    60;
  const conversion: CostingConversionCounts = {
    smtPads,
    bgaBalls: sum(pcba.filter(isBga).map((row) => row.padsTotal)),
    chipPads0402or0201: sum(
      pcba
        .filter((row) => ['0402', '0201'].includes(lower(row.line.package)))
        .map((row) => row.padsTotal),
    ),
    thtPins,
    smtPlacements: sum(pcba.filter((row) => lower(row.line.mount) === 'smt').map((row) => row.line.qtyPerUnit)),
    thtParts: sum(pcba.filter((row) => lower(row.line.mount) === 'tht').map((row) => row.line.qtyPerUnit)),
    bgaDevices,
    uniquePcbaLines: pcba.filter((row) => !isCategory(row.line, 'pcb')).length,
    labourMinutes,
    testMinutes,
    padsByPackage: [...packages.entries()].map(([pkg, entry]) => ({ package: pkg, ...entry })),
  };

  // A. PCBA (Summary!C36-C50)
  const pcbaComponentsUsd = extOf(pcba.filter((row) => !isCategory(row.line, 'pcb')));
  const pcbaEstimatesUsd = extOf(pcba.filter((row) => row.line.priceStatus === 'estimate'));
  const pcbaMemoryUsd = extOf(pcba.filter((row) => isCategory(row.line, 'memory')));
  const barePcbUsd = extOf(priced.filter((row) => isCategory(row.line, 'pcb')));
  const pcbaOverheadUsd = (pcbaComponentsUsd + barePcbUsd) * materialUplift;
  const pcbaMaterialUsd = pcbaComponentsUsd + barePcbUsd + pcbaOverheadUsd;
  const smtPlacementUsd = inrToUsd(smtPads * inputs.smtPerPadInr);
  const bgaAdderUsd = inrToUsd(bgaDevices * inputs.bgaPerDeviceInr);
  const doubleSidedUsd = inrToUsd(inputs.doubleSidedPerBoardInr);
  const thtSolderingUsd = inrToUsd(thtPins * inputs.thtPerPinInr);
  const aoiXrayUsd = inrToUsd(inputs.aoiXrayPerBoardInr);
  const programmingTestUsd = inrToUsd(inputs.programmingTestPerBoardInr);
  const depanelUsd = inrToUsd(inputs.depanelPerBoardInr);
  const pcbaConversionUsd =
    smtPlacementUsd + bgaAdderUsd + doubleSidedUsd + thtSolderingUsd + aoiXrayUsd + programmingTestUsd + depanelUsd;
  const pcbaCostUsd = pcbaMaterialUsd + pcbaConversionUsd;

  // B. Box build (Summary!C53-C62). C53 is what is left of the section after the three
  // budgetary/pass-through buckets, so the four always add up to the section's material.
  const boxBudgetaryUsd = extOf(
    box.filter((row) => row.line.priceStatus === 'budgetary' && !isCategory(row.line, 'packaging')),
  );
  const boxPackagingUsd = extOf(
    box.filter((row) => row.line.priceStatus === 'budgetary' && isCategory(row.line, 'packaging')),
  );
  const boxPassThroughUsd = extOf(box.filter((row) => row.line.priceStatus === 'passThrough'));
  const boxPartsUsd = materialBoxBuildUsd - boxBudgetaryUsd - boxPackagingUsd - boxPassThroughUsd;
  const boxOverheadUsd = (boxPartsUsd + boxBudgetaryUsd + boxPackagingUsd + boxPassThroughUsd) * materialUplift;
  const boxMaterialUsd = boxPartsUsd + boxBudgetaryUsd + boxPackagingUsd + boxPassThroughUsd + boxOverheadUsd;
  const assemblyLabourUsd = inrToUsd(labourMinutes * inputs.labourPerMinuteInr);
  const testStationsUsd = inrToUsd(testMinutes * inputs.testStationPerMinuteInr);
  const agingUsd = inrToUsd(inputs.agingPerUnitInr);
  const boxConversionUsd = assemblyLabourUsd + testStationsUsd + agingUsd;

  // C. Total (Summary!C65-C74)
  const totalCostUsd = pcbaCostUsd + boxMaterialUsd + boxConversionUsd;
  const profitUsd = totalCostUsd * inputs.profitPct;
  const unitPriceUsd = totalCostUsd + profitUsd;

  // Cost-Down sheet: each proposal priced against the step before it, so tiers add up.
  const lineById = new Map(sheet.bomLines.map((line) => [line.id, line]));
  const pricedById = new Map(priced.map((row) => [row.line.id, row]));
  const proposalById = new Map(sheet.costDown.map((proposal) => [proposal.id, proposal]));
  const proposals = sheet.costDown.map((proposal) => {
    const linked = proposal.bomLineId ? lineById.get(proposal.bomLineId) : undefined;
    const basedOn = proposal.basedOnProposalId ? proposalById.get(proposal.basedOnProposalId) : undefined;
    const qtyPerUnit = linked ? linked.qtyPerUnit : proposal.qtyPerUnit;
    const linkedUnitUsd = linked
      ? (pricedById.get(linked.id)?.unitPriceUsd ?? linked.unitPriceUsd)
      : proposal.currentUnitUsd;
    const currentUnitUsd = basedOn ? basedOn.proposedUnitUsd : linkedUnitUsd;
    const materialSavingUsd = Math.max(0, qtyPerUnit * (currentUnitUsd - proposal.proposedUnitUsd));
    return {
      proposal,
      id: proposal.id,
      qtyPerUnit,
      currentUnitUsd,
      materialSavingUsd,
      priceImpactUsd:
        materialSavingUsd * (proposal.savingKind === 'conversion' ? 1 + inputs.profitPct : toPrice),
    };
  });
  const tierRows = (predicate: (proposal: CostingCostDownProposal) => boolean) =>
    proposals.filter((row) => predicate(row.proposal));
  const step = (
    key: CostingCostDownStep['key'],
    rows: typeof proposals,
    before: number,
  ): CostingCostDownStep => {
    const priceImpactUsd = sum(rows.map((row) => row.priceImpactUsd));
    const priceAfterUsd = before - priceImpactUsd;
    return {
      key,
      proposals: rows.length,
      materialSavingUsd: sum(rows.map((row) => row.materialSavingUsd)),
      priceImpactUsd,
      priceAfterUsd,
      cutVsQuote: unitPriceUsd === 0 ? 0 : 1 - priceAfterUsd / unitPriceUsd,
    };
  };
  const t0 = step('t0', tierRows((p) => p.tier === 't0'), unitPriceUsd);
  const t1High = step('t1High', tierRows((p) => p.tier === 't1' && p.confidence === 'high'), t0.priceAfterUsd);
  const t1Medium = step('t1Medium', tierRows((p) => p.tier === 't1' && p.confidence === 'medium'), t1High.priceAfterUsd);
  const t1Low = step('t1Low', tierRows((p) => p.tier === 't1' && p.confidence === 'low'), t1Medium.priceAfterUsd);
  const t2 = step('t2', tierRows((p) => p.tier === 't2'), t1Low.priceAfterUsd);
  const memory = step('memory', tierRows((p) => p.tier === 'memory'), t2.priceAfterUsd);
  const tiers = [t0, t1High, t1Medium, t1Low, t2, memory];
  const all: CostingCostDownStep = {
    key: 'all',
    proposals: sum(tiers.map((tier) => tier.proposals)),
    materialSavingUsd: sum(tiers.map((tier) => tier.materialSavingUsd)),
    priceImpactUsd: sum(tiers.map((tier) => tier.priceImpactUsd)),
    priceAfterUsd: memory.priceAfterUsd,
    cutVsQuote: memory.cutVsQuote,
  };
  // The alternative memory route replaces the memory step rather than following it.
  const altRows = tierRows((p) => p.tier === 'memoryAlt');
  const altImpact = sum(altRows.map((row) => row.priceImpactUsd));
  const altPrice = memory.priceAfterUsd + memory.priceImpactUsd - altImpact;
  const memoryAlt: CostingCostDownStep = {
    key: 'memoryAlt',
    proposals: altRows.length,
    materialSavingUsd: sum(altRows.map((row) => row.materialSavingUsd)),
    priceImpactUsd: altImpact,
    priceAfterUsd: altPrice,
    cutVsQuote: unitPriceUsd === 0 ? 0 : 1 - altPrice / unitPriceUsd,
  };
  const quoteStep: CostingCostDownStep = {
    key: 'quote',
    proposals: 0,
    materialSavingUsd: 0,
    priceImpactUsd: 0,
    priceAfterUsd: unitPriceUsd,
    cutVsQuote: 0,
  };

  const summary: CostingSummary = {
    pcbUnitPriceUsd,
    pcbaComponentsUsd,
    pcbaEstimatesUsd,
    pcbaMemoryUsd,
    barePcbUsd,
    pcbaOverheadUsd,
    pcbaMaterialUsd,
    smtPlacementUsd,
    bgaAdderUsd,
    doubleSidedUsd,
    thtSolderingUsd,
    aoiXrayUsd,
    programmingTestUsd,
    depanelUsd,
    pcbaConversionUsd,
    pcbaCostUsd,
    boxPartsUsd,
    boxBudgetaryUsd,
    boxPackagingUsd,
    boxPassThroughUsd,
    boxOverheadUsd,
    boxMaterialUsd,
    assemblyLabourUsd,
    testStationsUsd,
    agingUsd,
    boxConversionUsd,
    totalCostUsd,
    profitUsd,
    unitPriceUsd,
    tbqAtBudgetaryUsd: (boxBudgetaryUsd + boxPackagingUsd + boxPassThroughUsd) * toPrice,
    unitPriceExMemoryUsd: unitPriceUsd - pcbaMemoryUsd * toPrice,
    pcbaOnlyPriceUsd: pcbaCostUsd * (1 + inputs.profitPct),
    contractValueUsd: unitPriceUsd * inputs.volume,
    materialShareOfPrice: safeDivide(pcbaMaterialUsd + boxMaterialUsd, unitPriceUsd),
    priceAfterAllCostDownUsd: all.priceAfterUsd,
    nreTotalUsd: sum(sheet.nreLines.map((line) => line.amountUsd)),
  };

  const lines: CostingLineResult[] = priced.map((row) => ({
    id: row.line.id,
    unitPriceUsd: row.unitPriceUsd,
    padsTotal: row.padsTotal,
    pinsTotal: row.pinsTotal,
    extUsd: row.extUsd,
    extInr: row.extUsd * fx,
    shareOfMaterial: safeDivide(row.extUsd, materialTotalUsd),
  }));

  let cumulative = 0;
  const topDrivers = [...lines]
    .sort((a, b) => b.extUsd - a.extUsd)
    .slice(0, TOP_DRIVER_COUNT)
    .map((line) => {
      cumulative += line.shareOfMaterial;
      return { id: line.id, extUsd: line.extUsd, share: line.shareOfMaterial, cumulativeShare: cumulative };
    });

  return {
    lines,
    materialPcbaUsd,
    materialBoxBuildUsd,
    materialTotalUsd,
    conversion,
    summary,
    costDown: {
      steps: [quoteStep, t0, t1High, t1Medium, t1Low, t2, memory, all, memoryAlt],
      proposals: proposals.map((row) => ({
        id: row.id,
        qtyPerUnit: row.qtyPerUnit,
        currentUnitUsd: row.currentUnitUsd,
        materialSavingUsd: row.materialSavingUsd,
        priceImpactUsd: row.priceImpactUsd,
      })),
    },
    topDrivers,
  };
};

// ── Customer-facing split ───────────────────────────────────────────

/** The eight box build quote line kinds a costing sheet's price is shown to the customer in. */
export const COSTING_CATEGORY_KEYS = [
  'component_procurement',
  'pcb_fabrication',
  'pcb_assembly',
  'firmware_programming',
  'enclosure_manufacturing',
  'product_assembly',
  'testing_validation',
  'packaging_logistics',
] as const;
export type CostingCategoryKey = (typeof COSTING_CATEGORY_KEYS)[number];
export type CostingCategoryAmounts = Record<CostingCategoryKey, number>;

/**
 * The unit cost of one SKU split into the customer's eight quote categories. Each material
 * overhead is shared out in proportion to the material it was charged on, so the eight add up
 * to the total cost exactly and no overhead line is ever shown on its own.
 */
export const toCategoryCosts = (summary: CostingSummary): CostingCategoryAmounts => {
  const pcbaBase = summary.pcbaComponentsUsd + summary.barePcbUsd;
  const boxBase =
    summary.boxPartsUsd + summary.boxBudgetaryUsd + summary.boxPackagingUsd + summary.boxPassThroughUsd;
  const pcbaShare = (part: number) => safeDivide(summary.pcbaOverheadUsd * part, pcbaBase);
  const boxShare = (part: number) => safeDivide(summary.boxOverheadUsd * part, boxBase);
  const boxParts = summary.boxPartsUsd + summary.boxPassThroughUsd;
  return {
    component_procurement:
      summary.pcbaComponentsUsd + pcbaShare(summary.pcbaComponentsUsd) + boxParts + boxShare(boxParts),
    pcb_fabrication: summary.barePcbUsd + pcbaShare(summary.barePcbUsd),
    pcb_assembly:
      summary.smtPlacementUsd +
      summary.bgaAdderUsd +
      summary.doubleSidedUsd +
      summary.thtSolderingUsd +
      summary.aoiXrayUsd +
      summary.depanelUsd,
    firmware_programming: summary.programmingTestUsd,
    enclosure_manufacturing: summary.boxBudgetaryUsd + boxShare(summary.boxBudgetaryUsd),
    product_assembly: summary.assemblyLabourUsd,
    testing_validation: summary.testStationsUsd + summary.agingUsd,
    packaging_logistics: summary.boxPackagingUsd + boxShare(summary.boxPackagingUsd),
  };
};

/** The same split at the price the customer pays: each category cost plus the sheet's profit. */
export const toCategoryPrices = (
  summary: CostingSummary,
  inputs: CostingInputs,
): CostingCategoryAmounts => {
  const costs = toCategoryCosts(summary);
  const withProfit = (cost: number) => cost * (1 + inputs.profitPct);
  return {
    component_procurement: withProfit(costs.component_procurement),
    pcb_fabrication: withProfit(costs.pcb_fabrication),
    pcb_assembly: withProfit(costs.pcb_assembly),
    firmware_programming: withProfit(costs.firmware_programming),
    enclosure_manufacturing: withProfit(costs.enclosure_manufacturing),
    product_assembly: withProfit(costs.product_assembly),
    testing_validation: withProfit(costs.testing_validation),
    packaging_logistics: withProfit(costs.packaging_logistics),
  };
};
