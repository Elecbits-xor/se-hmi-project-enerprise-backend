/**
 * The base template a new costing sheet starts from: the commercial inputs, rupee rate card and
 * bare-PCB calculator of the Elecbits box build quote template (SE_ET6G2_7in_PRO_BoxBuild_Quote_Y1),
 * with the one bare-board line every sheet needs and nothing product-specific.
 *
 * The template's BOM, stations, NRE and cost-down belong to the product it was priced for, so they
 * are not copied here; a sheet for a similar SKU starts as a copy of an existing sheet instead.
 */
import type { CostingSheetData } from './boxbuild.costing.engine.js';

export const COSTING_TEMPLATE_KEY = 'boxbuild-costing-v1';

export const createCostingTemplateData = (): CostingSheetData => ({
  inputs: {
    volume: 14543,
    purchaseLot: 3650,
    fxInrPerUsd: 95,
    landedCostPct: 0.03,
    materialOverheadPct: 0.04,
    profitPct: 0.08,
    smtPerPadInr: 0.1,
    bgaPerDeviceInr: 5,
    doubleSidedPerBoardInr: 6,
    thtPerPinInr: 0.6,
    aoiXrayPerBoardInr: 10,
    programmingTestPerBoardInr: 45,
    depanelPerBoardInr: 6,
    labourPerMinuteInr: 6,
    testStationPerMinuteInr: 10,
    agingPerUnitInr: 25,
    pcbLayers: 6,
    pcbLengthMm: 170,
    pcbWidthMm: 76.4,
    pcbPanelLossPct: 0.15,
    pcbPricePerM2Usd: 190,
  },
  bomLines: [
    {
      id: 'PCB-1',
      section: 'pcba',
      lineNo: '1',
      partNo: '',
      description: 'Bare PCB',
      category: 'PCB',
      package: '',
      mount: '',
      qtyPerUnit: 1,
      make: '',
      mpn: '',
      refDes: '',
      padsPerPart: 0,
      pinsPerPart: 0,
      unitPriceUsd: 0,
      priceBreak: '',
      priceSource: 'PCB calculator (Summary inputs)',
      priceStatus: 'estimate',
      statusLabel: 'Estimate - PCB calculator',
      attritionPct: 0.01,
      notes: '',
      isBarePcb: true,
    },
  ],
  stations: [],
  nreLines: [],
  costDown: [],
  openItems: [],
});
