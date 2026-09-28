import type { CreateFabProjectInput } from '../../fab-schemas/index.js';
import {
  BLOCKING_PARAMS,
  UnsupportedBoardOption,
  adjustmentLog,
  type AdjustmentLog,
  type JlcpcbAdjustment,
} from './jlcpcb.adjustments.js';
import {
  APPEARANCE_QUALITY_LABEL,
  BOARD_OUTLINE_TOLERANCE_LABEL,
  BOX_TYPE_LABEL,
  COPPER_TYPE_LABEL,
  COVERLAY_COLOR_LABEL,
  COVERLAY_THICKNESS_LABEL,
  EMI_SHIELDING_FILM_LABEL,
  FLYING_PROBE_TEST_CODE,
  INSPECTION_REPORT_LABEL,
  JLCPCB_DEFAULT_OPTION,
  MARK_ON_PCB_CODE,
  MATERIAL_CONSTANTS,
  MATERIAL_TYPE_FR4_LABEL,
  MATERIAL_TYPE_ROGERS_LABEL,
  MATERIAL_TYPE_TEFLON_LABEL,
  MIN_VIA_HOLE_SIZE_LABEL,
  PCB_COLOR_CODE,
  PLATE_TYPE,
  PRESS_FIT_HOLE_LABEL,
  SERVICE_CODES,
  SILKSCREEN_TECHNOLOGY_LABEL,
  SUBSTRATE_TYPE_LABEL,
  SURFACE_FINISH_CODE,
  VIA_COVERING_CODE,
  VIA_PLATING_METHOD_LABEL,
  X_OUT_BOARD_LABEL,
} from './jlcpcb.labels.js';
import type { ServiceConfigKey } from './jlcpcb.labels.js';

/**
 * Project -> JLCPCB `pcbParam`.
 *
 * Everything vendor-specific lives here: integer codes, display strings, and the
 * material constants JLCPCB wants but the customer never picks. The stored project keeps
 * exactly what was configured; this file is the only place that speaks JLC.
 *
 * Divergences from the reference mappers, all deliberate:
 *  - `goldFinger` reflects the customer's choice. The reference computes
 *    `goldFingers === "No" ? 0 : 0` — both branches zero — so gold fingers have never
 *    reached the vendor. Pending confirmation that this was a bug and not a deliberate
 *    suppression (docs/15 §11.2 Q8b).
 *  - `packageBox` sends the chosen box type. The reference collapses both options to
 *    "Blank box", so "With Company Logo" could never take effect.
 *  - `orderType` follows `stencilRequired`, and `achieveDate` follows the shipping
 *    speed. Both are hardcoded in the reference, so neither choice reached JLC.
 */

interface ServiceConfigVo {
  serviceConfigCode: string;
  serviceConfigShow: string;
  configOptionShow: string;
}

/**
 * A positional `pcbParam` code that must exist.
 *
 * Unlike a service config there is no default to fall back to — the field is always sent — so an
 * unmapped value would travel as `undefined` and JLC would reject the whole request with a code
 * nobody could read back to a choice (`pcb_copper_weight_error` is one we have collected). These
 * are the board's electrical and material identity, so refusing is right anyway.
 */
const requireCode = <T extends number | string>(
  param: string,
  value: string,
  codes: Record<string, T>,
): T => {
  const code = codes[value];
  if (code === undefined) throw new UnsupportedBoardOption(param, value);
  return code;
};

/** Accumulates the serviceConfigVos array, skipping anything not chosen. */
const serviceConfigs = () => {
  const items: ServiceConfigVo[] = [];
  return {
    add: (key: ServiceConfigKey, value: string | undefined): void => {
      if (value === undefined) return;
      const { code, label } = SERVICE_CODES[key];
      items.push({
        serviceConfigCode: code,
        serviceConfigShow: label,
        configOptionShow: value,
      });
    },
    all: (): ServiceConfigVo[] => items,
  };
};

/** Panel dimensions travel only with a panel order; the schema guarantees the pair. */
const panelParams = (packaging: {
  deliveryFormat: string;
  panelRow?: number;
  panelColumn?: number;
}) =>
  packaging.deliveryFormat === 'panel_by_customer'
    ? {
        panelFlag: 1,
        panelByJLCPCB_X: packaging.panelRow,
        panelByJLCPCB_Y: packaging.panelColumn,
      }
    : { panelFlag: 0 };

/**
 * The parameters every material sends the same way, so the six branches below stay
 * about what actually differs between substrates.
 */
const commonParams = (input: CreateFabProjectInput, log?: AdjustmentLog) => {
  const spec = input.pcbSpecification;
  const packaging = input.packagingAndHandling;

  /*
   * Mark-on-PCB: JLCPCB cannot mark either order-number variant (see MARK_ON_PCB_CODE).
   *
   * This used to throw, which cost the entire quote over a silkscreen mark — the single
   * commonest reason this integration has never produced a price. It is cosmetic, so it is
   * omitted and recorded instead: the board is the board, and Elecbits is told the mark is
   * not on it.
   */
  const markOnPcb = MARK_ON_PCB_CODE[packaging.markOnPcb];
  if (markOnPcb === undefined) {
    log?.record({
      param: 'markOnPcb',
      label: 'Mark on PCB',
      requested: packaging.markOnPcb,
      applied: null,
      kind: 'omitted',
    });
  }

  return {
    plateType: PLATE_TYPE[input.baseMaterial],
    layer: spec.layers,
    length: spec.length,
    width: spec.width,
    qty: input.pcbQuantity,
    thickness: spec.pcbThickness,
    differentDesign: spec.differentDesign,
    materialDetails: 0,
    // Blocking: the pad finish changes solderability and cost, so a board JLC cannot finish
    // the way the customer asked is not a board we price cheaply and forward.
    surfaceFinish: requireCode('surfaceFinish', spec.surfaceFinish, SURFACE_FINISH_CODE),
    // `remove_mark` is JLC's own "no mark", which is what an unsupported mark degrades to —
    // recorded above.
    markOnPcb: markOnPcb ?? MARK_ON_PCB_CODE.remove_mark,
    ...panelParams(packaging),
  };
};

/**
 * JLCPCB's standard outer copper, in oz.
 *
 * `outerCopperWeight` is OPTIONAL on our side for five of the six substrates, and MANDATORY to
 * JLCPCB: a payload without it is refused outright with `pcb_copper_weight_error` (code 2107).
 * FR4 and flex sent `el.outerCopperWeight` straight through, so a customer who left the field
 * alone — the commonest FR4 configuration there is — produced a request with no `copperWeight`
 * key at all, because an `undefined` property simply disappears in `JSON.stringify`. The board
 * never got priced and nothing said why.
 *
 * 1 oz is JLCPCB's own default for these tiers, so the board priced is the board the customer
 * described. It is recorded all the same: a weight nobody chose is still a weight the price
 * depends on, and Elecbits should see that it was assumed rather than asked for.
 *
 * Note this is NOT the blocking path. `outerCopperWeight` is in BLOCKING_PARAMS, which covers a
 * customer choosing a weight JLC cannot build — that still refuses the quote. This covers the
 * opposite case: no choice to honour at all.
 */
const JLCPCB_DEFAULT_OUTER_COPPER_OZ = 1;

const outerCopperWeight = (chosen: number | undefined, log?: AdjustmentLog): number => {
  if (chosen !== undefined) return chosen;

  log?.record({
    param: 'outerCopperWeight',
    label: 'Outer copper weight',
    requested: 'not specified',
    applied: `${JLCPCB_DEFAULT_OUTER_COPPER_OZ} oz`,
    kind: 'defaulted',
  });
  return JLCPCB_DEFAULT_OUTER_COPPER_OZ;
};

/**
 * Add an option only when the customer's choice differs from JLCPCB's default.
 *
 * The whole point of the module: a default-valued option is a no-op on price, and on the
 * 1-layer and 8-layer tiers it is fatal -- those accept no process options at all, and a
 * payload of defaults is refused where an empty one prices (docs/16-jlcpcb-fixes.md Fix 3).
 * `label` maps our value to JLCPCB's string; a value with no label is left to the caller,
 * which knows whether that means "refuse" or "not offered here".
 */
const addIfChosen = (
  svc: ReturnType<typeof serviceConfigs>,
  key: ServiceConfigKey,
  value: string | undefined,
  jlcpcbDefault: string,
  label: Record<string, string>,
  log?: AdjustmentLog,
): void => {
  if (value === undefined || value === jlcpcbDefault) return;

  const mapped = label[value];
  if (mapped === undefined) {
    /*
     * JLCPCB has no equivalent for what the customer chose.
     *
     * This used to fall through to `svc.add(key, undefined)`, which returns early — so the
     * option vanished and the quote came back priced for a board nobody had asked for, with
     * nothing anywhere to say so. Now it is either refused or recorded.
     */
    if (BLOCKING_PARAMS.has(key)) throw new UnsupportedBoardOption(key, value);
    log?.record({
      param: key,
      label: SERVICE_CODES[key].label,
      requested: value,
      // JLC prices it at its own default, which is what an absent service config means.
      applied: jlcpcbDefault,
      kind: 'substituted',
    });
    return;
  }

  svc.add(key, mapped);
};

/** The boolean shape: JLCPCB's default is always "No", so only a yes travels. */
const addIfYes = (
  svc: ReturnType<typeof serviceConfigs>,
  key: ServiceConfigKey,
  enabled: boolean,
): void => {
  if (enabled) svc.add(key, 'Yes');
};

/** Options shared across materials, added to the accumulator in a consistent order. */
const addCommonServiceConfigs = (
  svc: ReturnType<typeof serviceConfigs>,
  input: CreateFabProjectInput,
  log?: AdjustmentLog,
): void => {
  const packaging = input.packagingAndHandling;
  addIfYes(svc, 'paperBetweenPcb', packaging.paperBetweenPcbs);
  addIfChosen(
    svc,
    'packageBox',
    packaging.boxType,
    JLCPCB_DEFAULT_OPTION.boxType,
    BOX_TYPE_LABEL,
    log,
  );
  // Flex's packaging group has no xOutBoard at all — the narrowing here is the union
  // doing its job, not a defensive check.
  if ('xOutBoard' in packaging) {
    addIfChosen(
      svc,
      'xOutBoard',
      packaging.xOutBoard,
      JLCPCB_DEFAULT_OPTION.xOutBoard,
      X_OUT_BOARD_LABEL,
      log,
    );
  }
  addIfChosen(
    svc,
    'appearanceQuality',
    input.testingQualityAndIdentification.appearanceQuality,
    JLCPCB_DEFAULT_OPTION.appearanceQuality,
    APPEARANCE_QUALITY_LABEL,
    log,
  );
  // Sent only when the customer opted in, never as an explicit "No".
  //
  // The reference sends CPF for Teflon but has it COMMENTED OUT for FR-4, with no note
  // saying why — most likely because JLCPCB rejected it there. Omitting the parameter
  // when the answer is "no" means the default path for every material sends nothing at
  // all, so an unsupported-service rejection can only ever affect an order that actually
  // asked for sign-off (and that lands as a recorded `invalid_params`, not a lost quote).
  if (input.orderPreferences.confirmProductionFile) {
    svc.add('confirmProductionFile', 'Yes');
  }
};

/** Inspection reports are a multi-select; 'none' means the customer asked for none. */
const addInspectionReports = (
  svc: ReturnType<typeof serviceConfigs>,
  reports: readonly string[],
): void => {
  const wanted = reports.filter((r) => r !== 'none');
  for (const report of wanted) {
    svc.add('inspectionReport', INSPECTION_REPORT_LABEL[report]);
  }
};

/**
 * Build the vendor payload for a project. A total switch over the six substrates: a
 * seventh material fails to compile here until its mapping exists.
 */
export const mapToJlcpcbParams = (
  input: CreateFabProjectInput,
  log?: AdjustmentLog,
): Record<string, unknown> => {
  const svc = serviceConfigs();
  const params: Record<string, unknown> = commonParams(input, log);
  addCommonServiceConfigs(svc, input, log);

  switch (input.baseMaterial) {
    case 'fr4': {
      const { pcbSpecification: spec, electricalAndSurface: el } = input;
      params.pcbColor = PCB_COLOR_CODE[el.pcbColor];
      params.copperWeight = outerCopperWeight(el.outerCopperWeight, log);
      // Inner copper only exists at 4+ layers, and the FR4 schema refuses it below that — so an
      // undefined value on a 2-layer board is correct and the key rightly disappears.
      params.insideCuprumThickness = el.innerCopperWeight;
      params.viaCovering = VIA_COVERING_CODE[input.viasAndDrill.viaCovering];
      params.goldFinger = input.edgeAndMechanical.goldFingers ? 1 : 0;
      if (input.testingQualityAndIdentification.flyingProbeTest) {
        params.flyingProbeTest =
          FLYING_PROBE_TEST_CODE[input.testingQualityAndIdentification.flyingProbeTest];
      }

      addIfChosen(
        svc,
        'materialType',
        spec.materialType,
        JLCPCB_DEFAULT_OPTION.materialTypeFr4,
        MATERIAL_TYPE_FR4_LABEL,
      );
      addIfChosen(
        svc,
        'boardOutlineTolerance',
        spec.boardOutlineTolerance,
        JLCPCB_DEFAULT_OPTION.boardOutlineTolerance,
        BOARD_OUTLINE_TOLERANCE_LABEL,
        log,
      );
      addIfChosen(
        svc,
        'minViaHoleSize',
        input.viasAndDrill.minViaHoleSize,
        JLCPCB_DEFAULT_OPTION.minViaHoleSize,
        MIN_VIA_HOLE_SIZE_LABEL,
        log,
      );
      addIfChosen(
        svc,
        'viaPlatingMethod',
        input.viasAndDrill.viaPlatingMethod,
        JLCPCB_DEFAULT_OPTION.viaPlatingMethod,
        VIA_PLATING_METHOD_LABEL,
        log,
      );
      addIfYes(svc, 'edgePlating', input.edgeAndMechanical.edgePlating);
      addIfYes(svc, 'backdrill', input.edgeAndMechanical.backdrill.enabled);
      addIfChosen(
        svc,
        'pressFitHole',
        input.edgeAndMechanical.pressFitHole,
        JLCPCB_DEFAULT_OPTION.pressFitHole,
        PRESS_FIT_HOLE_LABEL,
        log,
      );
      addIfYes(
        svc,
        'fourWireKelvinTest',
        input.testingQualityAndIdentification.fourWireKelvinTest,
      );
      addIfYes(svc, 'ulMarking', input.testingQualityAndIdentification.ulMarking);
      addIfChosen(
        svc,
        'silkscreenTechnology',
        input.testingQualityAndIdentification.silkscreenTechnology,
        JLCPCB_DEFAULT_OPTION.silkscreenTechnology,
        SILKSCREEN_TECHNOLOGY_LABEL,
        log,
      );
      addInspectionReports(svc, input.testingQualityAndIdentification.inspectionReports);
      break;
    }

    case 'aluminum': {
      const { electricalAndSurface: el } = input;
      params.pcbColor = PCB_COLOR_CODE[el.pcbColor];
      params.copperWeight = outerCopperWeight(el.outerCopperWeight, log);
      params.goldFinger = input.edgeAndMechanical.goldFingers ? 1 : 0;

      svc.add('thermalConductivity', MATERIAL_CONSTANTS.aluminum.thermalConductivity);
      svc.add('breakDownVoltage', MATERIAL_CONSTANTS.aluminum.breakDownVoltage);
      addIfYes(svc, 'ulMarking', input.testingQualityAndIdentification.ulMarking);
      addIfChosen(
        svc,
        'silkscreenTechnology',
        input.testingQualityAndIdentification.silkscreenTechnology,
        JLCPCB_DEFAULT_OPTION.silkscreenTechnology,
        SILKSCREEN_TECHNOLOGY_LABEL,
        log,
      );
      addInspectionReports(svc, input.testingQualityAndIdentification.inspectionReports);
      break;
    }

    case 'copper': {
      const { electricalAndSurface: el } = input;
      params.pcbColor = PCB_COLOR_CODE[el.pcbColor];
      params.copperWeight = outerCopperWeight(el.outerCopperWeight, log);
      params.goldFinger = 0;

      svc.add('thermalConductivity', MATERIAL_CONSTANTS.copper.thermalConductivity);
      svc.add('copperStructure', MATERIAL_CONSTANTS.copper.copperStructure);
      break;
    }

    case 'flex': {
      const { pcbSpecification: spec, electricalAndSurface: el } = input;
      // Flex has no pcbColor — the coverlay plays that role. Transparent has no colour
      // code, so it rides as yellow (JLC's own fallback) and travels precisely in the
      // coverlayColor service config below.
      params.pcbColor =
        el.coverlayColor === 'transparent'
          ? PCB_COLOR_CODE.yellow
          : PCB_COLOR_CODE[el.coverlayColor];
      params.copperWeight = outerCopperWeight(el.outerCopperWeight, log);
      params.goldThickness = spec.goldThickness;
      params.goldFinger = input.edgeAndMechanical.goldFingers.present ? 1 : 0;

      svc.add('copperType', COPPER_TYPE_LABEL[el.copperType]);
      svc.add('coverlayColor', COVERLAY_COLOR_LABEL[el.coverlayColor]);
      if (el.coverlayThickness) {
        svc.add('coverlayThickness', COVERLAY_THICKNESS_LABEL[el.coverlayThickness]);
      }
      if (el.substrateType) {
        svc.add('substrateType', SUBSTRATE_TYPE_LABEL[el.substrateType]);
      }
      svc.add('emiShieldingFilm', EMI_SHIELDING_FILM_LABEL[el.emiShieldingFilm]);
      break;
    }

    case 'rogers': {
      const { pcbSpecification: spec, electricalAndSurface: el } = input;
      params.pcbColor = PCB_COLOR_CODE[el.pcbColor];
      params.copperWeight = outerCopperWeight(el.outerCopperWeight, log);
      params.goldThickness = spec.goldThickness;
      params.viaCovering = VIA_COVERING_CODE[input.viasAndDrill.viaCovering];
      params.goldFinger = 0;

      svc.add('highFrequencyMaterialType', MATERIAL_TYPE_ROGERS_LABEL[spec.materialType]);
      addIfYes(
        svc,
        'fourWireKelvinTest',
        input.testingQualityAndIdentification.fourWireKelvinTest,
      );
      addIfYes(svc, 'ulMarking', input.testingQualityAndIdentification.ulMarking);
      break;
    }

    case 'ptfe_teflon': {
      const { pcbSpecification: spec, electricalAndSurface: el } = input;
      params.pcbColor = PCB_COLOR_CODE[el.pcbColor];
      params.copperWeight = outerCopperWeight(el.outerCopperWeight, log);
      params.goldThickness = spec.goldThickness;
      if (input.viasAndDrill.viaCovering) {
        params.viaCovering = VIA_COVERING_CODE[input.viasAndDrill.viaCovering];
      }
      params.goldFinger = 0;

      svc.add('highFrequencyMaterialType', MATERIAL_TYPE_TEFLON_LABEL[spec.materialType]);
      addIfYes(svc, 'ulMarking', input.testingQualityAndIdentification.ulMarking);
      break;
    }
  }

  params.serviceConfigVos = svc.all();
  return params;
};

/**
 * The full request body. We quote the bare board only — `orderType` is fixed at 1 (PCB,
 * no stencil); a stencil is not part of the fabrication quote. `achieveDate` is the one
 * order-level knob we vary: Express asks JLC for the shortest build.
 */
export const buildJlcpcbRequest = (
  input: CreateFabProjectInput,
): { request: Record<string, unknown>; adjustments: JlcpcbAdjustment[] } => {
  // The log travels with the build rather than being derived afterwards: only the mapper knows
  // which of the customer's choices it could not express, and it knows it exactly once.
  const log = adjustmentLog();
  const pcbParam = mapToJlcpcbParams(input, log);

  return {
    request: {
      // 1 = PCB only. Stencil (orderType 2) is intentionally not offered here.
      orderType: 1,
      // Target build days. Express asks for the shortest JLC offers.
      achieveDate: input.packagingAndHandling.shippingSpeed === 'express' ? 2 : 5,
      country: input.orderPreferences.destinationCountry === 'India' ? 'IN' : 'IN',
      fileKey: '',
      pcbParam,
    },
    adjustments: log.all(),
  };
};
