import {
  APPEARANCE_QUALITIES_IPC2_ONLY,
  COPPER_WEIGHTS_OUTER_TEFLON,
  ELECTRICAL_TESTS_FULL_ONLY,
  GOLD_THICKNESSES,
  LAYERS_TEFLON,
  MATERIAL_TYPES_TEFLON,
  PCB_COLORS_GREEN,
  PCB_THICKNESS_TEFLON,
  SILKSCREEN_COLORS_WHITE,
  SURFACE_FINISHES_ENIG,
  VIA_COVERINGS_BASIC,
} from '../fab.constants.js';
import { z } from '../../../shared/zod.js';
import { commonProjectFields, packagingBaseSchema } from './common.schema.js';
import { numberEnum } from './common.number.js';
import { checkPanelDimensions } from './common.rules.js';

/**
 * PTFE Teflon — the lowest-loss microwave laminate. Two layers, ENIG, green only.
 *
 * Near-identical to Rogers, differing in the laminate grades on offer and in having no
 * 4-wire Kelvin test (the reference pins that field to "No", i.e. not available). The
 * two are kept as separate arms rather than one parameterised schema because their
 * option sets are set by the vendor and drift independently.
 */

export const teflonSpec = z.strictObject({
  layers: numberEnum(LAYERS_TEFLON),
  length: z.number().positive().min(3).max(590), // JLCPCB: Rogers / PTFE from 3 x 3 mm
  width: z.number().positive().min(3).max(438),
  pcbThickness: numberEnum(PCB_THICKNESS_TEFLON),
  materialType: z.enum(MATERIAL_TYPES_TEFLON).default('zyf300ca_c'),
  surfaceFinish: z.enum(SURFACE_FINISHES_ENIG).default('enig'),
  goldThickness: numberEnum(GOLD_THICKNESSES).optional(),
  differentDesign: z.number().int().min(1).max(50).default(1),
});

export const teflonElectricalAndSurface = z.strictObject({
  outerCopperWeight: numberEnum(COPPER_WEIGHTS_OUTER_TEFLON).optional(),
  pcbColor: z.enum(PCB_COLORS_GREEN).default('green'),
  silkscreenColor: z.enum(SILKSCREEN_COLORS_WHITE).default('white'),
});

export const teflonViasAndDrill = z.strictObject({
  viaCovering: z.enum(VIA_COVERINGS_BASIC).optional(),
});

export const teflonTesting = z.strictObject({
  electricalTest: z.enum(ELECTRICAL_TESTS_FULL_ONLY).optional(),
  appearanceQuality: z.enum(APPEARANCE_QUALITIES_IPC2_ONLY).default('ipc_class_2'),
  ulMarking: z.boolean().default(false),
});

export const teflonProjectSchema = z
  .strictObject({
    ...commonProjectFields,
    baseMaterial: z.literal('ptfe_teflon'),
    pcbSpecification: teflonSpec,
    electricalAndSurface: teflonElectricalAndSurface,
    viasAndDrill: teflonViasAndDrill,
    testingQualityAndIdentification: teflonTesting,
    packagingAndHandling: packagingBaseSchema,
  })
  .superRefine((input, ctx) => {
    checkPanelDimensions(input.packagingAndHandling, ctx);
  });
