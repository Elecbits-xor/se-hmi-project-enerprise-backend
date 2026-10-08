import {
  APPEARANCE_QUALITIES,
  COPPER_TYPES,
  COPPER_WEIGHTS_OUTER_FLEX,
  COVERLAY_COLORS,
  COVERLAY_THICKNESSES,
  EMI_SHIELDING_FILMS,
  FLEX_COVERLAY_BY_COPPER,
  FLEX_THICKNESS_BY_LAYERS,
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

    // JLCPCB's flex thickness ranges: 1–2 layers up to 0.2 mm, 4 layers from 0.2 mm.
    const { layers, pcbThickness } = input.pcbSpecification;
    const thicknesses = FLEX_THICKNESS_BY_LAYERS[layers];
    if (thicknesses && !thicknesses.includes(pcbThickness)) {
      ctx.addIssue({
        code: 'custom',
        path: ['pcbSpecification', 'pcbThickness'],
        message: `A ${layers}-layer flex board must be ${Math.min(...thicknesses)}-${Math.max(...thicknesses)}mm thick`,
      });
    }

    // The coverlay build follows the copper weight; either may be left for the fab to pick.
    const { outerCopperWeight, coverlayThickness } = input.electricalAndSurface;
    const expectedCoverlay =
      outerCopperWeight === undefined
        ? undefined
        : FLEX_COVERLAY_BY_COPPER[String(outerCopperWeight)];
    if (
      expectedCoverlay &&
      coverlayThickness !== undefined &&
      coverlayThickness !== expectedCoverlay
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['electricalAndSurface', 'coverlayThickness'],
        message: `${outerCopperWeight} oz copper takes the ${expectedCoverlay} coverlay`,
      });
    }
  });
