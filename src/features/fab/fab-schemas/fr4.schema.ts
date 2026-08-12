import {
  APPEARANCE_QUALITIES,
  BEVELING_ANGLES,
  BOARD_OUTLINE_TOLERANCES,
  COPPER_WEIGHTS_INNER_FR4,
  COPPER_WEIGHTS_OUTER_FR4,
  ELECTRICAL_TESTS_FULL_ONLY,
  FLYING_PROBE_TESTS,
  FR4_MAX_DIMENSIONS_MM,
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
} from '../../../shared/constants/fab.constants.js';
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
  length: z.number().positive().min(5),
  width: z.number().positive().min(5),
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

/** The FR-4 arm of the create request. */
export const fr4ProjectSchema = z
  .strictObject({
    ...commonProjectFields,
    baseMaterial: z.literal('fr4'),
    pcbSpecification: fr4Spec,
    electricalAndSurface: fr4ElectricalAndSurface,
    viasAndDrill: fr4ViasAndDrill,
    edgeAndMechanical: fr4EdgeAndMechanical,
    testingQualityAndIdentification: fr4Testing,
    packagingAndHandling: packagingBaseSchema,
  })
  .superRefine((input, ctx) => {
    checkPanelDimensions(input.packagingAndHandling, ctx);

    const { layers, length, width, surfaceFinish, pcbThickness, goldThickness } =
      input.pcbSpecification;

    // Panel size a fab line can run, which grows slightly with layer count. The table
    // is keyed 1/2/4/6, and everything above 6 shares the 6-layer limit.
    const limitKey = layers >= 6 ? 6 : layers;
    const limit = FR4_MAX_DIMENSIONS_MM[limitKey];
    if (limit) {
      if (length > limit.length) {
        ctx.addIssue({
          code: 'custom',
          path: ['pcbSpecification', 'length'],
          message: `For ${layers} layers the maximum length is ${limit.length}mm`,
        });
      }
      if (width > limit.width) {
        ctx.addIssue({
          code: 'custom',
          path: ['pcbSpecification', 'width'],
          message: `For ${layers} layers the maximum width is ${limit.width}mm`,
        });
      }
    }

    // A 6-layer stack-up is pressed too thin for a hot-air levelled finish, and cannot
    // be built at 0.6mm at all.
    if (layers === 6) {
      if (surfaceFinish === 'hasl_with_lead' || surfaceFinish === 'leadfree_hasl') {
        ctx.addIssue({
          code: 'custom',
          path: ['pcbSpecification', 'surfaceFinish'],
          message: 'A 6-layer board cannot use a HASL finish; choose ENIG',
        });
      }
      if (pcbThickness === 0.6) {
        ctx.addIssue({
          code: 'custom',
          path: ['pcbSpecification', 'pcbThickness'],
          message: 'A 6-layer board cannot be 0.6mm thick',
        });
      }
    }

    // Gold thickness is a property of ENIG plating; on a HASL board there is no gold.
    if (goldThickness !== undefined && surfaceFinish !== 'enig') {
      ctx.addIssue({
        code: 'custom',
        path: ['pcbSpecification', 'goldThickness'],
        message: 'Gold thickness applies only to an ENIG surface finish',
      });
    }

    // A 1- or 2-layer board has no inner layers to plate. The reference silently
    // deleted this field; rejecting it means the customer finds out that their choice
    // isn't buildable rather than discovering later that it was dropped.
    if (input.electricalAndSurface.innerCopperWeight !== undefined && layers < 4) {
      ctx.addIssue({
        code: 'custom',
        path: ['electricalAndSurface', 'innerCopperWeight'],
        message: 'Inner copper weight applies only to boards with 4 or more layers',
      });
    }
  });
