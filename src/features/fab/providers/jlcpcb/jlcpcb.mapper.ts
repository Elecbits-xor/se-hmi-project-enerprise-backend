import createError from 'http-errors';
import type { CreateFabProjectInput } from '../../fab-schemas/index.js';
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
  yesNo,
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
const commonParams = (input: CreateFabProjectInput) => {
  const spec = input.pcbSpecification;
  const packaging = input.packagingAndHandling;

  if (!(packaging.markOnPcb in MARK_ON_PCB_CODE)) {
    // Reachable for both order-number variants, which JLCPCB cannot mark (see
    // MARK_ON_PCB_CODE). Refusing records an `invalid_params` attempt naming the option;
    // sending a code JLCPCB rejects cost the whole quote and reported only that the
    // parameters were bad. The project is still created -- a provider that cannot price a
    // spec is not an error, just no price.
    throw createError(
      422,
      `JLCPCB does not support the mark-on-PCB option "${packaging.markOnPcb}"`,
      { code: 'VENDOR_OPTION_UNSUPPORTED' },
    );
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
    surfaceFinish: SURFACE_FINISH_CODE[spec.surfaceFinish],
    markOnPcb: MARK_ON_PCB_CODE[packaging.markOnPcb],
    ...panelParams(packaging),
  };
};

/** Options shared across materials, added to the accumulator in a consistent order. */
const addCommonServiceConfigs = (
  svc: ReturnType<typeof serviceConfigs>,
  input: CreateFabProjectInput,
): void => {
  const packaging = input.packagingAndHandling;
  svc.add('paperBetweenPcb', yesNo(packaging.paperBetweenPcbs));
  svc.add('packageBox', BOX_TYPE_LABEL[packaging.boxType]);
  // Flex's packaging group has no xOutBoard at all — the narrowing here is the union
  // doing its job, not a defensive check.
  if ('xOutBoard' in packaging && packaging.xOutBoard) {
    svc.add('xOutBoard', X_OUT_BOARD_LABEL[packaging.xOutBoard]);
  }
  svc.add(
    'appearanceQuality',
    APPEARANCE_QUALITY_LABEL[input.testingQualityAndIdentification.appearanceQuality],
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
): Record<string, unknown> => {
  const svc = serviceConfigs();
  const params: Record<string, unknown> = commonParams(input);
  addCommonServiceConfigs(svc, input);

  switch (input.baseMaterial) {
    case 'fr4': {
      const { pcbSpecification: spec, electricalAndSurface: el } = input;
      params.pcbColor = PCB_COLOR_CODE[el.pcbColor];
      params.copperWeight = el.outerCopperWeight;
      params.insideCuprumThickness = el.innerCopperWeight;
      params.viaCovering = VIA_COVERING_CODE[input.viasAndDrill.viaCovering];
      params.goldFinger = input.edgeAndMechanical.goldFingers ? 1 : 0;
      if (input.testingQualityAndIdentification.flyingProbeTest) {
        params.flyingProbeTest =
          FLYING_PROBE_TEST_CODE[input.testingQualityAndIdentification.flyingProbeTest];
      }

      svc.add('materialType', MATERIAL_TYPE_FR4_LABEL[spec.materialType]);
      if (spec.boardOutlineTolerance) {
        svc.add(
          'boardOutlineTolerance',
          BOARD_OUTLINE_TOLERANCE_LABEL[spec.boardOutlineTolerance],
        );
      }
      if (input.viasAndDrill.minViaHoleSize) {
        svc.add(
          'minViaHoleSize',
          MIN_VIA_HOLE_SIZE_LABEL[input.viasAndDrill.minViaHoleSize],
        );
      }
      if (input.viasAndDrill.viaPlatingMethod) {
        svc.add(
          'viaPlatingMethod',
          VIA_PLATING_METHOD_LABEL[input.viasAndDrill.viaPlatingMethod],
        );
      }
      svc.add('edgePlating', yesNo(input.edgeAndMechanical.edgePlating));
      svc.add('backdrill', yesNo(input.edgeAndMechanical.backdrill.enabled));
      svc.add('pressFitHole', PRESS_FIT_HOLE_LABEL[input.edgeAndMechanical.pressFitHole]);
      svc.add(
        'fourWireKelvinTest',
        yesNo(input.testingQualityAndIdentification.fourWireKelvinTest),
      );
      svc.add('ulMarking', yesNo(input.testingQualityAndIdentification.ulMarking));
      if (input.testingQualityAndIdentification.silkscreenTechnology) {
        svc.add(
          'silkscreenTechnology',
          SILKSCREEN_TECHNOLOGY_LABEL[
            input.testingQualityAndIdentification.silkscreenTechnology
          ],
        );
      }
      addInspectionReports(svc, input.testingQualityAndIdentification.inspectionReports);
      break;
    }

    case 'aluminum': {
      const { electricalAndSurface: el } = input;
      params.pcbColor = PCB_COLOR_CODE[el.pcbColor];
      params.copperWeight = el.outerCopperWeight ?? 1;
      params.goldFinger = input.edgeAndMechanical.goldFingers ? 1 : 0;

      svc.add('thermalConductivity', MATERIAL_CONSTANTS.aluminum.thermalConductivity);
      svc.add('breakDownVoltage', MATERIAL_CONSTANTS.aluminum.breakDownVoltage);
      svc.add('ulMarking', yesNo(input.testingQualityAndIdentification.ulMarking));
      if (input.testingQualityAndIdentification.silkscreenTechnology) {
        svc.add(
          'silkscreenTechnology',
          SILKSCREEN_TECHNOLOGY_LABEL[
            input.testingQualityAndIdentification.silkscreenTechnology
          ],
        );
      }
      addInspectionReports(svc, input.testingQualityAndIdentification.inspectionReports);
      break;
    }

    case 'copper': {
      const { electricalAndSurface: el } = input;
      params.pcbColor = PCB_COLOR_CODE[el.pcbColor];
      params.copperWeight = el.outerCopperWeight;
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
      params.copperWeight = el.outerCopperWeight;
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
      params.copperWeight = el.outerCopperWeight ?? 1;
      params.goldThickness = spec.goldThickness;
      params.viaCovering = VIA_COVERING_CODE[input.viasAndDrill.viaCovering];
      params.goldFinger = 0;

      svc.add('highFrequencyMaterialType', MATERIAL_TYPE_ROGERS_LABEL[spec.materialType]);
      svc.add(
        'fourWireKelvinTest',
        yesNo(input.testingQualityAndIdentification.fourWireKelvinTest),
      );
      svc.add('ulMarking', yesNo(input.testingQualityAndIdentification.ulMarking));
      break;
    }

    case 'ptfe_teflon': {
      const { pcbSpecification: spec, electricalAndSurface: el } = input;
      params.pcbColor = PCB_COLOR_CODE[el.pcbColor];
      params.copperWeight = el.outerCopperWeight ?? 1;
      params.goldThickness = spec.goldThickness;
      if (input.viasAndDrill.viaCovering) {
        params.viaCovering = VIA_COVERING_CODE[input.viasAndDrill.viaCovering];
      }
      params.goldFinger = 0;

      svc.add('highFrequencyMaterialType', MATERIAL_TYPE_TEFLON_LABEL[spec.materialType]);
      svc.add('ulMarking', yesNo(input.testingQualityAndIdentification.ulMarking));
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
export const buildJlcpcbRequest = (input: CreateFabProjectInput) => ({
  // 1 = PCB only. Stencil (orderType 2) is intentionally not offered here.
  orderType: 1,
  // Target build days. Express asks for the shortest JLC offers.
  achieveDate: input.packagingAndHandling.shippingSpeed === 'express' ? 2 : 5,
  country: input.orderPreferences.destinationCountry === 'India' ? 'IN' : 'IN',
  fileKey: '',
  pcbParam: mapToJlcpcbParams(input),
});
