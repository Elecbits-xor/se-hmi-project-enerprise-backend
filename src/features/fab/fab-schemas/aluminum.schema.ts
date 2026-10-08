import {
  ALUMINUM_GOLD_FINGERS_MIN_MM,
  ALUMINUM_PANEL_MAX_MM,
  ALUMINUM_SILKSCREEN_BY_MASK,
  APPEARANCE_QUALITIES,
  BEVELING_ANGLES,
  COPPER_WEIGHTS_OUTER_ALUMINUM,
  ELECTRICAL_TESTS_ALL,
  INSPECTION_REPORTS_ALUMINUM,
  LAYERS_ALUMINUM,
  PCB_COLORS_WHITE_BLACK,
  PCB_THICKNESS_ALUMINUM,
  SILKSCREEN_COLORS_WHITE_BLACK,
  SILKSCREEN_TECHNOLOGIES,
  SURFACE_FINISHES_ALUMINUM,
} from '../fab.constants.js';
import { z } from '../../../shared/zod.js';
import {
  castellatedHolesSchema,
  commonProjectFields,
  packagingBaseSchema,
} from './common.schema.js';
import { numberEnum } from './common.number.js';
import { checkPanelDimensions } from './common.rules.js';

/**
 * Aluminum — a metal-core board for heat dissipation. Single layer only, no ENIG.
 *
 * It has no Vias & Drill group: the reference fixes both of its via fields to single
 * literals (1.6mm, non-plated through holes), which makes them facts about how Aluminum
 * is manufactured rather than anything the customer chooses. Those constants belong to
 * the vendor mapper, not to a stored request (docs/15 §4.5). The same reasoning removes
 * thermal conductivity (1W), breakdown voltage (3000V), minimum trace width/spacing
 * (0.127mm) and trace-to-outline (0.4mm) from the Electrical & Surface group.
 */

export const aluminumSpec = z.strictObject({
  layers: numberEnum(LAYERS_ALUMINUM),
  length: z.number().positive().min(5).max(602),
  width: z.number().positive().min(5).max(506),
  pcbThickness: numberEnum(PCB_THICKNESS_ALUMINUM),
  surfaceFinish: z.enum(SURFACE_FINISHES_ALUMINUM),
  differentDesign: z.number().int().min(1).max(50).default(1),
});

export const aluminumElectricalAndSurface = z.strictObject({
  outerCopperWeight: numberEnum(COPPER_WEIGHTS_OUTER_ALUMINUM).optional(),
  pcbColor: z.enum(PCB_COLORS_WHITE_BLACK).default('white'),
  // Defaults to black on a white board — the reverse of every other material.
  silkscreenColor: z.enum(SILKSCREEN_COLORS_WHITE_BLACK).default('black'),
});

export const aluminumEdgeAndMechanical = z.strictObject({
  goldFingers: z.boolean().default(false),
  beveling: z.enum(BEVELING_ANGLES).default('none'),
  castellatedHoles: castellatedHolesSchema,
  edgeRounding: z.boolean().default(false),
});

export const aluminumTesting = z.strictObject({
  electricalTest: z.enum(ELECTRICAL_TESTS_ALL).optional(),
  appearanceQuality: z.enum(APPEARANCE_QUALITIES).default('ipc_class_2'),
  inspectionReports: z.array(z.enum(INSPECTION_REPORTS_ALUMINUM)).default([]),
  silkscreenTechnology: z.enum(SILKSCREEN_TECHNOLOGIES).optional(),
  ulMarking: z.boolean().default(false),
});

export const aluminumProjectSchema = z
  .strictObject({
    ...commonProjectFields,
    baseMaterial: z.literal('aluminum'),
    pcbSpecification: aluminumSpec,
    electricalAndSurface: aluminumElectricalAndSurface,
    edgeAndMechanical: aluminumEdgeAndMechanical,
    testingQualityAndIdentification: aluminumTesting,
    packagingAndHandling: packagingBaseSchema,
  })
  .superRefine((input, ctx) => {
    checkPanelDimensions(input.packagingAndHandling, ctx);

    // A customer-supplied Aluminum panel is capped well below the single-board maximum:
    // the metal core makes a large panel too heavy and too prone to warping to route.
    if (input.packagingAndHandling.deliveryFormat === 'panel_by_customer') {
      const { length, width } = input.pcbSpecification;
      if (length > ALUMINUM_PANEL_MAX_MM) {
        ctx.addIssue({
          code: 'custom',
          path: ['pcbSpecification', 'length'],
          message: `Panel by customer caps Aluminum length at ${ALUMINUM_PANEL_MAX_MM}mm`,
        });
      }
      if (width > ALUMINUM_PANEL_MAX_MM) {
        ctx.addIssue({
          code: 'custom',
          path: ['pcbSpecification', 'width'],
          message: `Panel by customer caps Aluminum width at ${ALUMINUM_PANEL_MAX_MM}mm`,
        });
      }
    }

    // JLCPCB prints the opposite colour on each mask: black on white, white on black.
    const { pcbColor, silkscreenColor } = input.electricalAndSurface;
    const expectedSilkscreen = ALUMINUM_SILKSCREEN_BY_MASK[pcbColor];
    if (expectedSilkscreen && silkscreenColor !== expectedSilkscreen) {
      ctx.addIssue({
        code: 'custom',
        path: ['electricalAndSurface', 'silkscreenColor'],
        message: `A ${pcbColor} solder mask is printed with ${expectedSilkscreen} silkscreen`,
      });
    }

    const edge = input.edgeAndMechanical;
    const { length, width } = input.pcbSpecification;
    // Aluminum is drilled with non-plated holes only: no plated half-holes.
    if (edge.castellatedHoles.present) {
      ctx.addIssue({
        code: 'custom',
        path: ['edgeAndMechanical', 'castellatedHoles'],
        message:
          'Aluminum boards have non-plated holes only; castellated holes are not offered',
      });
    }
    if (edge.goldFingers && Math.min(length, width) < ALUMINUM_GOLD_FINGERS_MIN_MM) {
      ctx.addIssue({
        code: 'custom',
        path: ['edgeAndMechanical', 'goldFingers'],
        message: `Gold fingers need a board of at least ${ALUMINUM_GOLD_FINGERS_MIN_MM} x ${ALUMINUM_GOLD_FINGERS_MIN_MM}mm`,
      });
    }
    if (!edge.goldFingers && edge.beveling !== 'none') {
      ctx.addIssue({
        code: 'custom',
        path: ['edgeAndMechanical', 'beveling'],
        message: 'Beveling applies only to a gold-finger edge',
      });
    }
  });
