import {
  APPEARANCE_QUALITIES,
  COPPER_TYPES,
  COPPER_WEIGHTS_OUTER_FLEX,
  COVERLAY_COLORS,
  COVERLAY_THICKNESSES,
  EMI_SHIELDING_FILMS,
  FLEX_ADHESIVE_TAPES,
  FLEX_COVERLAY_BY_COPPER,
  FLEX_COVERLAY_COLOR_BY_SUBSTRATE,
  FLEX_DEFAULT_COPPER_OZ,
  FLEX_STIFFENER_THICKNESS_MM,
  FLEX_STIFFENER_TYPES,
  FLEX_SUBSTRATES_4_LAYER,
  FLEX_COVERLAY_BY_SUBSTRATE,
  FLEX_SINGLE_PCB_MAX_MM,
  FLEX_THICKNESS_BY_LAYERS,
  FLEX_THICKNESS_BY_SUBSTRATE,
  FLEX_THIN_COPPER_MIN_LAYERS,
  GOLD_FINGER_THICKNESS_MM,
  GOLD_THICKNESSES,
  LAYERS_FLEX,
  MARK_ON_PCB_OPTIONS_WITH_BARCODE,
  PCB_THICKNESS_FLEX,
  SILKSCREEN_COLORS_WHITE_BLACK,
  SUBSTRATE_TYPES,
  SURFACE_FINISHES_ENIG,
} from '../fab.constants.js';
import { z } from '../../../shared/zod.js';
import { commonProjectFields, flexPackagingSchema } from './common.schema.js';
import { numberEnum } from './common.number.js';
import { checkPanelDimensions } from './common.rules.js';

/**
 * Flex — polyimide, the substrate that bends. The least like the others:
 *
 *  - no `pcbColor`: the coverlay is the flexible equivalent of solder mask, so its
 *    colour plays that role;
 *  - a construction cluster (coverlay, substrate, EMI shielding, grounding) that no
 *    rigid material has;
 *  - gold fingers carry their own thickness in millimetres, distinct from the ENIG
 *    plating depth in microinches — `goldThickness` and `goldFingersThickness` are
 *    different measurements of different things;
 *  - no X-out board and no edge features beyond gold fingers;
 *  - no Vias & Drill group at all.
 *
 * A flat "one shape for every material" model would carry all of this as
 * optional-everywhere fields; on its own arm it is simply what Flex is.
 */

export const flexSpec = z.strictObject({
  layers: numberEnum(LAYERS_FLEX),
  length: z.number().positive().min(5).max(250),
  width: z.number().positive().min(5).max(600),
  pcbThickness: numberEnum(PCB_THICKNESS_FLEX),
  surfaceFinish: z.enum(SURFACE_FINISHES_ENIG).default('enig'),
  goldThickness: numberEnum(GOLD_THICKNESSES).optional(),
  differentDesign: z.number().int().min(1).max(50).default(1),
});

export const flexElectricalAndSurface = z.strictObject({
  copperType: z.enum(COPPER_TYPES).default('electro_deposited'),
  outerCopperWeight: numberEnum(COPPER_WEIGHTS_OUTER_FLEX).optional(),
  silkscreenColor: z.enum(SILKSCREEN_COLORS_WHITE_BLACK).default('white'),
  coverlayColor: z.enum(COVERLAY_COLORS).default('yellow'),
  coverlayThickness: z.enum(COVERLAY_THICKNESSES).optional(),
  substrateType: z.enum(SUBSTRATE_TYPES).optional(),
  emiShieldingFilm: z.enum(EMI_SHIELDING_FILMS).default('without'),
  grounding: z.boolean().default(false),
});

/**
 * Gold fingers on Flex carry a plating thickness in mm — the one edge feature Flex has,
 * and the only one anywhere that needs a dependent value, so it is discriminated rather
 * than a boolean beside an optional number.
 */
export const flexEdgeAndMechanical = z.strictObject({
  goldFingers: z
    .discriminatedUnion('present', [
      z.strictObject({ present: z.literal(false) }),
      z.strictObject({
        present: z.literal(true),
        thickness: z
          .number()
          .min(GOLD_FINGER_THICKNESS_MM.min)
          .max(GOLD_FINGER_THICKNESS_MM.max)
          .optional(),
      }),
    ])
    .default({ present: false }),
  /*
   * Captured, not yet acted on: JLCPCB's quote API has no stiffener or tape parameter, so these
   * are recorded for the fab line (and priced on review) rather than sent.
   */
  stiffener: z
    .strictObject({
      type: z.enum(FLEX_STIFFENER_TYPES),
      thickness: z.number().positive(),
    })
    .optional(),
  adhesiveTape: z.enum(FLEX_ADHESIVE_TAPES).optional(),
});

/** Appearance quality is the only thing Flex is asked about here. */
export const flexTesting = z.strictObject({
  appearanceQuality: z.enum(APPEARANCE_QUALITIES).default('ipc_class_2'),
});

/** No X-out board (Flex has never had it), and the 2D barcode is available. */
export const flexPackaging = flexPackagingSchema.extend({
  markOnPcb: z.enum(MARK_ON_PCB_OPTIONS_WITH_BARCODE).default('remove_mark'),
});

export const flexProjectSchema = z
  .strictObject({
    ...commonProjectFields,
    baseMaterial: z.literal('flex'),
    pcbSpecification: flexSpec,
    electricalAndSurface: flexElectricalAndSurface,
    edgeAndMechanical: flexEdgeAndMechanical,
    testingQualityAndIdentification: flexTesting,
    packagingAndHandling: flexPackaging,
  })
  .superRefine((input, ctx) => {
    checkPanelDimensions(input.packagingAndHandling, ctx);

    const issue = (path: string[], message: string) =>
      ctx.addIssue({ code: 'custom', path, message });
    const { layers, pcbThickness, length, width } = input.pcbSpecification;
    const { outerCopperWeight, coverlayThickness, substrateType } =
      input.electricalAndSurface;

    // JLCPCB's finished thicknesses: per layer count, then per substrate when one is chosen.
    const forSubstrate = substrateType
      ? FLEX_THICKNESS_BY_SUBSTRATE[substrateType]?.[layers]
      : undefined;
    const thicknesses = forSubstrate ?? FLEX_THICKNESS_BY_LAYERS[layers];
    if (thicknesses && !thicknesses.includes(pcbThickness)) {
      issue(
        ['pcbSpecification', 'pcbThickness'],
        `A ${layers}-layer flex board${forSubstrate ? ` on ${substrateType}` : ''} must be ${thicknesses.join(' / ')}mm thick`,
      );
    }

    // 0.33 oz copper is a double-sided / 4-layer option.
    if (outerCopperWeight === 0.33 && layers < FLEX_THIN_COPPER_MIN_LAYERS) {
      issue(
        ['electricalAndSurface', 'outerCopperWeight'],
        '0.33 oz copper needs 2 or more layers',
      );
    }

    // 4-layer flex is built on 25 µm PI only.
    if (
      layers === 4 &&
      substrateType &&
      !FLEX_SUBSTRATES_4_LAYER.includes(substrateType)
    ) {
      issue(
        ['electricalAndSurface', 'substrateType'],
        '4-layer flex is offered on 25 µm PI only',
      );
    }

    // A transparent (PET) board takes a transparent coverlay.
    const coverlayColor = substrateType
      ? FLEX_COVERLAY_COLOR_BY_SUBSTRATE[substrateType]
      : undefined;
    if (coverlayColor && input.electricalAndSurface.coverlayColor !== coverlayColor) {
      issue(
        ['electricalAndSurface', 'coverlayColor'],
        `A ${substrateType} board takes a ${coverlayColor} coverlay`,
      );
    }

    // Stiffener thickness comes from the chosen material's list.
    const stiffener = input.edgeAndMechanical.stiffener;
    if (
      stiffener &&
      !FLEX_STIFFENER_THICKNESS_MM[stiffener.type]?.includes(stiffener.thickness)
    ) {
      issue(
        ['edgeAndMechanical', 'stiffener', 'thickness'],
        `A ${stiffener.type} stiffener is ${FLEX_STIFFENER_THICKNESS_MM[stiffener.type]?.join(' / ')}mm thick`,
      );
    }

    // The coverlay follows the substrate (50 µm PI, transparent PET), else the copper weight
    // (1 oz when left blank, which is what the quote is priced at).
    const bySubstrate = substrateType
      ? FLEX_COVERLAY_BY_SUBSTRATE[substrateType]
      : undefined;
    const expectedCoverlay =
      bySubstrate !== undefined
        ? bySubstrate
        : FLEX_COVERLAY_BY_COPPER[String(outerCopperWeight ?? FLEX_DEFAULT_COPPER_OZ)];
    if (expectedCoverlay === '' && coverlayThickness !== undefined) {
      issue(
        ['electricalAndSurface', 'coverlayThickness'],
        'A transparent flex board takes a fixed PET coverlay; leave coverlay thickness unset',
      );
    } else if (
      expectedCoverlay &&
      coverlayThickness !== undefined &&
      coverlayThickness !== expectedCoverlay
    ) {
      issue(
        ['electricalAndSurface', 'coverlayThickness'],
        bySubstrate
          ? `A ${substrateType} board takes the ${expectedCoverlay} coverlay`
          : `${outerCopperWeight} oz copper takes the ${expectedCoverlay} coverlay`,
      );
    }

    // A single board is capped below the panel-with-rails limit.
    if (
      input.packagingAndHandling.deliveryFormat === 'single_pcb' &&
      (length > FLEX_SINGLE_PCB_MAX_MM.length || width > FLEX_SINGLE_PCB_MAX_MM.width)
    ) {
      issue(
        ['pcbSpecification', 'length'],
        `A single flex board can be at most ${FLEX_SINGLE_PCB_MAX_MM.length} x ${FLEX_SINGLE_PCB_MAX_MM.width}mm; larger boards need a panel with rails`,
      );
    }
  });
