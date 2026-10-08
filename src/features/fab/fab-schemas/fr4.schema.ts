import {
  APPEARANCE_QUALITIES,
  BEVELING_ANGLES,
  BOARD_OUTLINE_TOLERANCES,
  COPPER_WEIGHTS_INNER_FR4,
  COPPER_WEIGHTS_OUTER_FR4,
  ELECTRICAL_TESTS_FULL_ONLY,
  FLYING_PROBE_TESTS,
  FR4_MAX_DIMENSIONS_MM,
  FR4_EDGE_FEATURE_MIN_MM,
  FR4_GOLD_FINGERS_MIN_MM,
  FR4_MIN_DIMENSION_MM,
  FR4_MIN_LAYERS_FOR_IMPEDANCE,
  FR4_MIN_LAYERS_WITHOUT_HASL,
  FR4_HEAVY_COPPER_LAYERS,
  FR4_MIN_LAYERS_FOR_BACKDRILL,
  FR4_OSP_MIN_LAYERS,
  FR4_SINGLE_LAYER_VIA_COVERING,
  FR4_STANDARD_OUTER_COPPER_MAX_OZ,
  FR4_THINNEST_MM,
  FR4_STRICT_KELVIN_MIN_LAYERS,
  FR4_FILLED_VIA_COVERINGS,
  FR4_FILLED_VIA_MIN_LAYERS,
  FR4_MATERIALS_12_PLUS_LAYERS,
  FR4_MATERIALS_6_TO_10_LAYERS,
  FR4_MULTILAYER_ONLY_MATERIALS,
  FR4_STRICT_MATERIALS,
  FR4_STRICT_PRODUCT_TYPES,
  FR4_STRICT_TG155_LAYERS,
  FR4_THICKNESS_12_PLUS,
  FR4_THICKNESS_BY_LAYERS,
  FR4_THIN_CORE_CAPS,
  GOLD_THICKNESSES,
  INSPECTION_REPORTS_FR4,
  LAYERS_FR4,
  MATERIAL_TYPES_FR4,
  MIN_VIA_HOLE_SIZES,
  PCB_COLORS_FR4,
  PCB_THICKNESS_FR4,
  SILKSCREEN_COLORS_WHITE_BLACK,
  SILKSCREEN_TECHNOLOGIES,
  SURFACE_FINISHES_FR4,
  VIA_COVERINGS_FR4,
  VIA_PLATING_METHODS,
} from '../fab.constants.js';
import { z } from '../../../shared/zod.js';
import {
  backdrillSchema,
  castellatedHolesSchema,
  commonProjectFields,
  packagingBaseSchema,
  pressFitHoleSchema,
} from './common.schema.js';
import { numberEnum } from './common.number.js';
import { checkPanelDimensions } from './common.rules.js';

/**
 * FR-4 — the default substrate, and the only one that has every form section. Read this
 * file first: the other five are the same five groups with narrower option sets, and
 * with the sections that substrate doesn't offer simply absent.
 */

export const fr4Spec = z.strictObject({
  layers: numberEnum(LAYERS_FR4),
  // Millimetres. The upper bound depends on the layer count, so it is a cross-field
  // rule (fr4Rules below) rather than a max here.
  length: z.number().positive().min(FR4_MIN_DIMENSION_MM),
  width: z.number().positive().min(FR4_MIN_DIMENSION_MM),
  pcbThickness: numberEnum(PCB_THICKNESS_FR4),
  materialType: z.enum(MATERIAL_TYPES_FR4).default('fr4_tg135'),
  surfaceFinish: z.enum(SURFACE_FINISHES_FR4),
  // ENIG plating depth. Only meaningful with an ENIG finish — see fr4Rules.
  goldThickness: numberEnum(GOLD_THICKNESSES).optional(),
  // How many distinct board designs share the panel.
  differentDesign: z.number().int().min(1).max(50).default(1),
  // Target impedance in ohms, when the stack-up has to be controlled.
  impedanceControlValue: z.number().positive().optional(),
  boardOutlineTolerance: z.enum(BOARD_OUTLINE_TOLERANCES).optional(),
});

export const fr4ElectricalAndSurface = z.strictObject({
  outerCopperWeight: numberEnum(COPPER_WEIGHTS_OUTER_FR4).optional(),
  // Only exists on a board with inner layers — see fr4Rules.
  innerCopperWeight: numberEnum(COPPER_WEIGHTS_INNER_FR4).optional(),
  pcbColor: z.enum(PCB_COLORS_FR4).default('green'),
  silkscreenColor: z.enum(SILKSCREEN_COLORS_WHITE_BLACK).default('white'),
});

export const fr4ViasAndDrill = z.strictObject({
  viaCovering: z.enum(VIA_COVERINGS_FR4).default('tented'),
  viaPlatingMethod: z.enum(VIA_PLATING_METHODS).optional(),
  minViaHoleSize: z.enum(MIN_VIA_HOLE_SIZES).optional(),
});

export const fr4EdgeAndMechanical = z.strictObject({
  goldFingers: z.boolean().default(false),
  beveling: z.enum(BEVELING_ANGLES).default('none'),
  castellatedHoles: castellatedHolesSchema,
  edgeRounding: z.boolean().default(false),
  backdrill: backdrillSchema,
  edgePlating: z.boolean().default(false),
  blindSlots: z.boolean().default(false),
  pressFitHole: pressFitHoleSchema,
});

/**
 * Captured, not yet acted on: of these six, only `flyingProbeTest` and
 * `silkscreenTechnology` reach JLCPCB. The rest are recorded for the fab line and for
 * quoting once the vendor exposes them (docs/15 §4.3).
 */
export const fr4Testing = z.strictObject({
  electricalTest: z.enum(ELECTRICAL_TESTS_FULL_ONLY).optional(),
  flyingProbeTest: z.enum(FLYING_PROBE_TESTS).optional(),
  fourWireKelvinTest: z.boolean().default(false),
  appearanceQuality: z.enum(APPEARANCE_QUALITIES).default('ipc_class_2'),
  inspectionReports: z.array(z.enum(INSPECTION_REPORTS_FR4)).default([]),
  silkscreenTechnology: z.enum(SILKSCREEN_TECHNOLOGIES).optional(),
  ulMarking: z.boolean().default(false),
});

const fr4ProjectShape = z.strictObject({
  ...commonProjectFields,
  baseMaterial: z.literal('fr4'),
  pcbSpecification: fr4Spec,
  electricalAndSurface: fr4ElectricalAndSurface,
  viasAndDrill: fr4ViasAndDrill,
  edgeAndMechanical: fr4EdgeAndMechanical,
  testingQualityAndIdentification: fr4Testing,
  packagingAndHandling: packagingBaseSchema,
});

type Fr4Input = z.infer<typeof fr4ProjectShape>;
type Issue = (path: string[], message: string) => void;

const plural = (layers: number) => `${layers} layer${layers === 1 ? '' : 's'}`;

/**
 * JLCPCB's published FR-4 limits that hold at every layer count — thickness per layer
 * count, thin-core size caps, impedance, silkscreen pairing and the edge features. Each is
 * refused here rather than silently changed by the vendor mapper, so the customer finds out
 * their choice isn't buildable before it is quoted.
 */
const checkJlcpcbRules = (input: Fr4Input, issue: Issue) => {
  const { layers, length, width, pcbThickness, surfaceFinish, impedanceControlValue } =
    input.pcbSpecification;
  const { pcbColor, silkscreenColor } = input.electricalAndSurface;
  const edge = input.edgeAndMechanical;
  const smallerSide = Math.min(length, width);

  const thicknesses = FR4_THICKNESS_BY_LAYERS[layers] ?? FR4_THICKNESS_12_PLUS;
  if (!thicknesses.includes(pcbThickness)) {
    issue(
      ['pcbSpecification', 'pcbThickness'],
      `A ${layers}-layer board must be ${Math.min(...thicknesses)}-${Math.max(...thicknesses)}mm thick`,
    );
  }

  const thinCap = FR4_THIN_CORE_CAPS.find((cap) =>
    (cap.thicknesses as readonly number[]).includes(pcbThickness),
  );
  if (thinCap && Math.max(length, width) > thinCap.maxMm) {
    issue(
      ['pcbSpecification', 'length'],
      `A ${pcbThickness}mm board can be at most ${thinCap.maxMm} x ${thinCap.maxMm}mm`,
    );
  }

  if (impedanceControlValue !== undefined && layers < FR4_MIN_LAYERS_FOR_IMPEDANCE) {
    issue(
      ['pcbSpecification', 'impedanceControlValue'],
      `Impedance control needs ${FR4_MIN_LAYERS_FOR_IMPEDANCE} or more layers`,
    );
  }

  // Silkscreen follows the mask: black on white, white on every other colour.
  const expectedSilkscreen = pcbColor === 'white' ? 'black' : 'white';
  if (silkscreenColor !== expectedSilkscreen) {
    issue(
      ['electricalAndSurface', 'silkscreenColor'],
      `A ${pcbColor} solder mask is printed with ${expectedSilkscreen} silkscreen`,
    );
  }

  if (edge.goldFingers && smallerSide < FR4_GOLD_FINGERS_MIN_MM) {
    issue(
      ['edgeAndMechanical', 'goldFingers'],
      `Gold fingers need a board of at least ${FR4_GOLD_FINGERS_MIN_MM} x ${FR4_GOLD_FINGERS_MIN_MM}mm`,
    );
  }
  if (!edge.goldFingers && edge.beveling !== 'none') {
    issue(
      ['edgeAndMechanical', 'beveling'],
      'Beveling applies only to a gold-finger edge',
    );
  }

  if (
    (edge.castellatedHoles.present || edge.edgePlating) &&
    smallerSide < FR4_EDGE_FEATURE_MIN_MM
  ) {
    issue(
      ['edgeAndMechanical', edge.edgePlating ? 'edgePlating' : 'castellatedHoles'],
      `Castellated holes and edge plating need a board of at least ${FR4_EDGE_FEATURE_MIN_MM} x ${FR4_EDGE_FEATURE_MIN_MM}mm`,
    );
  }
  if (edge.edgePlating && surfaceFinish !== 'enig') {
    issue(
      ['edgeAndMechanical', 'edgePlating'],
      'Edge plating is offered on an ENIG finish only',
    );
  }

  // Heavy outer copper (2.5 / 3.5 / 4.5 oz) is a 2-layer process.
  const { outerCopperWeight } = input.electricalAndSurface;
  if (
    outerCopperWeight !== undefined &&
    outerCopperWeight > FR4_STANDARD_OUTER_COPPER_MAX_OZ &&
    !FR4_HEAVY_COPPER_LAYERS.includes(layers)
  ) {
    issue(
      ['electricalAndSurface', 'outerCopperWeight'],
      `Outer copper above ${FR4_STANDARD_OUTER_COPPER_MAX_OZ} oz is offered on 2-layer boards only`,
    );
  }

  // 0.4 mm boards take ENIG only and cannot be panelised.
  if (pcbThickness === FR4_THINNEST_MM) {
    if (surfaceFinish !== 'enig') {
      issue(
        ['pcbSpecification', 'surfaceFinish'],
        '0.4mm boards are offered with an ENIG finish only',
      );
    }
    if (input.packagingAndHandling.deliveryFormat !== 'single_pcb') {
      issue(
        ['packagingAndHandling', 'deliveryFormat'],
        '0.4mm boards cannot be panelised',
      );
    }
  }

  // OSP leaves bare copper: not on 1-layer boards, and not with the plated edge processes.
  if (surfaceFinish === 'osp') {
    if (layers < FR4_OSP_MIN_LAYERS) {
      issue(
        ['pcbSpecification', 'surfaceFinish'],
        'OSP is not offered on 1-layer boards',
      );
    }
    const conflicts = [
      edge.goldFingers && 'gold fingers',
      edge.castellatedHoles.present && 'castellated holes',
      edge.edgePlating && 'edge plating',
      edge.blindSlots && 'blind slots',
      edge.pressFitHole !== 'none' && 'press-fit holes',
    ].filter(Boolean);
    if (conflicts.length > 0) {
      issue(
        ['pcbSpecification', 'surfaceFinish'],
        `OSP cannot be combined with ${conflicts.join(', ')}`,
      );
    }
  }

  if (edge.backdrill.enabled && layers < FR4_MIN_LAYERS_FOR_BACKDRILL) {
    issue(
      ['edgeAndMechanical', 'backdrill'],
      `Backdrill needs ${FR4_MIN_LAYERS_FOR_BACKDRILL} or more layers`,
    );
  }

  // Aerospace and medical boards carry the Kelvin test, and Tg155 on 4 and 6 layers.
  if (FR4_STRICT_PRODUCT_TYPES.includes(input.orderPreferences.productType)) {
    if (
      layers >= FR4_STRICT_KELVIN_MIN_LAYERS &&
      !input.testingQualityAndIdentification.fourWireKelvinTest
    ) {
      issue(
        ['testingQualityAndIdentification', 'fourWireKelvinTest'],
        'Aerospace and medical boards require the 4-wire Kelvin test',
      );
    }
    if (
      FR4_STRICT_TG155_LAYERS.includes(layers) &&
      !FR4_STRICT_MATERIALS.includes(input.pcbSpecification.materialType)
    ) {
      issue(
        ['pcbSpecification', 'materialType'],
        'Aerospace and medical boards with 4 or 6 layers need FR4 Tg155 or a higher-Tg material',
      );
    }
  }

  // Some laminates are certified for multilayer boards only.
  if (
    layers <= 2 &&
    FR4_MULTILAYER_ONLY_MATERIALS.includes(input.pcbSpecification.materialType)
  ) {
    issue(
      ['pcbSpecification', 'materialType'],
      `${input.pcbSpecification.materialType} is offered on 4+ layer boards only`,
    );
  }

  // From 6 layers the form offers fewer laminates: Tg155 / Tg170 to 10 layers, Tg170 above.
  const layerMaterials =
    layers >= 12
      ? FR4_MATERIALS_12_PLUS_LAYERS
      : layers >= 6
        ? FR4_MATERIALS_6_TO_10_LAYERS
        : undefined;
  if (layerMaterials && !layerMaterials.includes(input.pcbSpecification.materialType)) {
    issue(
      ['pcbSpecification', 'materialType'],
      `A ${layers}-layer board is offered in ${layerMaterials.join(', ')} only`,
    );
  }

  // From 6 layers vias are filled; tented and plugged are not offered.
  if (
    layers >= FR4_FILLED_VIA_MIN_LAYERS &&
    !FR4_FILLED_VIA_COVERINGS.includes(input.viasAndDrill.viaCovering)
  ) {
    issue(
      ['viasAndDrill', 'viaCovering'],
      `From ${FR4_FILLED_VIA_MIN_LAYERS} layers vias are epoxy or copper-paste filled and capped`,
    );
  }
};

/**
 * Single-sided FR-4. JLCPCB drills 1-layer boards with non-plated holes only, so anything
 * that needs plating is refused.
 */
const checkSingleLayerPlating = (input: Fr4Input, issue: Issue) => {
  const vias = input.viasAndDrill;
  const edge = input.edgeAndMechanical;
  const noPlating = 'A 1-layer board has non-plated holes only';

  if (vias.viaCovering !== FR4_SINGLE_LAYER_VIA_COVERING) {
    issue(['viasAndDrill', 'viaCovering'], `${noPlating}; via covering does not apply`);
  }
  if (vias.viaPlatingMethod !== undefined) {
    issue(
      ['viasAndDrill', 'viaPlatingMethod'],
      `${noPlating}; via plating does not apply`,
    );
  }
  if (vias.minViaHoleSize !== undefined) {
    issue(['viasAndDrill', 'minViaHoleSize'], `${noPlating}; there are no vias`);
  }
  if (edge.castellatedHoles.present) {
    issue(
      ['edgeAndMechanical', 'castellatedHoles'],
      `${noPlating}; castellated holes need plating`,
    );
  }
  if (edge.edgePlating) {
    issue(
      ['edgeAndMechanical', 'edgePlating'],
      `${noPlating}; edge plating is not offered`,
    );
  }
  if (edge.backdrill.enabled) {
    issue(['edgeAndMechanical', 'backdrill'], `${noPlating}; backdrill does not apply`);
  }
  if (edge.blindSlots) {
    issue(
      ['edgeAndMechanical', 'blindSlots'],
      `${noPlating}; plated blind slots are not offered`,
    );
  }
  if (edge.pressFitHole !== 'none') {
    issue(
      ['edgeAndMechanical', 'pressFitHole'],
      `${noPlating}; press-fit holes need plating`,
    );
  }
  if (input.testingQualityAndIdentification.fourWireKelvinTest) {
    issue(
      ['testingQualityAndIdentification', 'fourWireKelvinTest'],
      `${noPlating}; the 4-wire Kelvin test checks plated vias`,
    );
  }
};

/** The FR-4 arm of the create request. */
export const fr4ProjectSchema = fr4ProjectShape.superRefine((input, ctx) => {
  checkPanelDimensions(input.packagingAndHandling, ctx);
  const issue: Issue = (path, message) => ctx.addIssue({ code: 'custom', path, message });

  const { layers, length, width, surfaceFinish, goldThickness } = input.pcbSpecification;

  // Panel size a fab line can run, which grows slightly with layer count. The table
  // is keyed 1/2/4/6, and everything above 6 shares the 6-layer limit.
  const limitKey = layers >= 6 ? 6 : layers;
  const limit = FR4_MAX_DIMENSIONS_MM[limitKey];
  if (limit) {
    if (length > limit.length) {
      issue(
        ['pcbSpecification', 'length'],
        `For ${plural(layers)} the maximum length is ${limit.length}mm`,
      );
    }
    if (width > limit.width) {
      issue(
        ['pcbSpecification', 'width'],
        `For ${plural(layers)} the maximum width is ${limit.width}mm`,
      );
    }
  }

  checkJlcpcbRules(input, issue);
  if (layers === 1) checkSingleLayerPlating(input, issue);

  // A 6+ layer stack-up is pressed too thin for a hot-air levelled finish.
  if (
    layers >= FR4_MIN_LAYERS_WITHOUT_HASL &&
    (surfaceFinish === 'hasl_with_lead' || surfaceFinish === 'leadfree_hasl')
  ) {
    issue(
      ['pcbSpecification', 'surfaceFinish'],
      `A ${layers}-layer board cannot use a HASL finish; choose ENIG`,
    );
  }

  // Gold thickness is a property of ENIG plating; on a HASL board there is no gold.
  if (goldThickness !== undefined && surfaceFinish !== 'enig') {
    issue(
      ['pcbSpecification', 'goldThickness'],
      'Gold thickness applies only to an ENIG surface finish',
    );
  }

  // A 1- or 2-layer board has no inner layers to plate. The reference silently
  // deleted this field; rejecting it means the customer finds out that their choice
  // isn't buildable rather than discovering later that it was dropped.
  if (input.electricalAndSurface.innerCopperWeight !== undefined && layers < 4) {
    issue(
      ['electricalAndSurface', 'innerCopperWeight'],
      'Inner copper weight applies only to boards with 4 or more layers',
    );
  }
});
