import {
  COPPER_CORE_SILKSCREEN_BY_MASK,
  APPEARANCE_QUALITIES,
  COPPER_WEIGHTS_OUTER_COPPER,
  ELECTRICAL_TESTS_ALL,
  LAYERS_COPPER,
  MARK_ON_PCB_OPTIONS_WITH_BARCODE,
  PCB_COLORS_WHITE_BLACK,
  PCB_THICKNESS_COPPER,
  SILKSCREEN_COLORS_WHITE_BLACK,
  SURFACE_FINISHES_OSP,
} from '../fab.constants.js';
import { z } from '../../../shared/zod.js';
import { commonProjectFields, packagingBaseSchema } from './common.schema.js';
import { numberEnum } from './common.number.js';
import { checkPanelDimensions } from './common.rules.js';

/**
 * Copper-core — the heaviest heat-sinking substrate. Single layer, OSP finish only.
 *
 * The narrowest material: no edge features, no via choices, and a testing group of two
 * fields. Copper's `copperStructure` (always Direct Heatsink) and `thermalConductivity`
 * (always 380W) are single-valued in the reference and so belong to the vendor mapper,
 * not to the request (docs/15 §4.5).
 *
 * The form shows a Tented/Untented via option for Copper, but the reference's Copper
 * schema has no via field and its mapper sends none — and the backend enums are
 * authoritative here, so no Vias & Drill group. Adding one later is one field plus a
 * mapper entry (docs/15 §11.1 Q9).
 */

export const copperSpec = z.strictObject({
  layers: numberEnum(LAYERS_COPPER),
  length: z.number().positive().min(5).max(480),
  width: z.number().positive().min(5).max(286),
  pcbThickness: numberEnum(PCB_THICKNESS_COPPER),
  surfaceFinish: z.enum(SURFACE_FINISHES_OSP).default('osp'),
  differentDesign: z.number().int().min(1).max(50).default(1),
});

export const copperElectricalAndSurface = z.strictObject({
  outerCopperWeight: numberEnum(COPPER_WEIGHTS_OUTER_COPPER).default(1),
  pcbColor: z.enum(PCB_COLORS_WHITE_BLACK).default('white'),
  silkscreenColor: z.enum(SILKSCREEN_COLORS_WHITE_BLACK).default('white'),
});

export const copperTesting = z.strictObject({
  electricalTest: z.enum(ELECTRICAL_TESTS_ALL).optional(),
  appearanceQuality: z.enum(APPEARANCE_QUALITIES).default('ipc_class_2'),
});

/**
 * Copper can serialise boards with a 2D barcode, which the four common materials
 * cannot — the one way its packaging differs from the base shape.
 */
export const copperPackaging = packagingBaseSchema.extend({
  markOnPcb: z.enum(MARK_ON_PCB_OPTIONS_WITH_BARCODE).default('remove_mark'),
});

export const copperProjectSchema = z
  .strictObject({
    ...commonProjectFields,
    baseMaterial: z.literal('copper'),
    pcbSpecification: copperSpec,
    electricalAndSurface: copperElectricalAndSurface,
    testingQualityAndIdentification: copperTesting,
    packagingAndHandling: copperPackaging,
  })
  .superRefine((input, ctx) => {
    checkPanelDimensions(input.packagingAndHandling, ctx);

    // JLCPCB prints the opposite colour on each mask, as on Aluminum.
    const { pcbColor, silkscreenColor } = input.electricalAndSurface;
    const expectedSilkscreen = COPPER_CORE_SILKSCREEN_BY_MASK[pcbColor];
    if (expectedSilkscreen && silkscreenColor !== expectedSilkscreen) {
      ctx.addIssue({
        code: 'custom',
        path: ['electricalAndSurface', 'silkscreenColor'],
        message: `A ${pcbColor} solder mask is printed with ${expectedSilkscreen} silkscreen`,
      });
    }
  });
