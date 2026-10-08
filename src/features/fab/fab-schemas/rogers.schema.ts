import {
  APPEARANCE_QUALITIES_IPC2_ONLY,
  COPPER_WEIGHTS_OUTER_ROGERS,
  ELECTRICAL_TESTS_FULL_ONLY,
  GOLD_THICKNESSES,
  LAYERS_ROGERS,
  MATERIAL_TYPES_ROGERS,
  PCB_COLORS_ROGERS,
  PCB_THICKNESS_ROGERS,
  SILKSCREEN_COLORS_WHITE,
  SURFACE_FINISHES_ENIG,
  VIA_COVERINGS_BASIC,
} from '../fab.constants.js';
import { z } from '../../../shared/zod.js';
import { commonProjectFields, packagingBaseSchema } from './common.schema.js';
import { numberEnum } from './common.number.js';
import { checkPanelDimensions } from './common.rules.js';

/**
 * Rogers RO4350B — a high-frequency laminate for RF work. Two layers, ENIG only.
 *
 * Has a Vias & Drill group (via covering is the one via choice offered) but no edge
 * features. Appearance quality is IPC Class 2 only: the "Superb Quality" upgrade the
 * common materials offer isn't available on this laminate.
 */

export const rogersSpec = z.strictObject({
  layers: numberEnum(LAYERS_ROGERS),
  length: z.number().positive().min(3).max(590), // JLCPCB: Rogers / PTFE from 3 x 3 mm
  width: z.number().positive().min(3).max(438),
  pcbThickness: numberEnum(PCB_THICKNESS_ROGERS),
  materialType: z.enum(MATERIAL_TYPES_ROGERS).default('ro4350b'),
  surfaceFinish: z.enum(SURFACE_FINISHES_ENIG).default('enig'),
  goldThickness: numberEnum(GOLD_THICKNESSES).optional(),
  differentDesign: z.number().int().min(1).max(50).default(1),
});

export const rogersElectricalAndSurface = z.strictObject({
  outerCopperWeight: numberEnum(COPPER_WEIGHTS_OUTER_ROGERS).optional(),
  pcbColor: z.enum(PCB_COLORS_ROGERS).default('green'),
  silkscreenColor: z.enum(SILKSCREEN_COLORS_WHITE).default('white'),
});

export const rogersViasAndDrill = z.strictObject({
  viaCovering: z.enum(VIA_COVERINGS_BASIC).default('tented'),
});

export const rogersTesting = z.strictObject({
  electricalTest: z.enum(ELECTRICAL_TESTS_FULL_ONLY).optional(),
  fourWireKelvinTest: z.boolean().default(false),
  appearanceQuality: z.enum(APPEARANCE_QUALITIES_IPC2_ONLY).default('ipc_class_2'),
  ulMarking: z.boolean().default(false),
});

export const rogersProjectSchema = z
  .strictObject({
    ...commonProjectFields,
    baseMaterial: z.literal('rogers'),
    pcbSpecification: rogersSpec,
    electricalAndSurface: rogersElectricalAndSurface,
    viasAndDrill: rogersViasAndDrill,
    testingQualityAndIdentification: rogersTesting,
    packagingAndHandling: packagingBaseSchema,
  })
  .superRefine((input, ctx) => {
    checkPanelDimensions(input.packagingAndHandling, ctx);
  });
