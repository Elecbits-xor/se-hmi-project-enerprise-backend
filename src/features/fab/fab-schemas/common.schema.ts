import { referencedProjectIdField } from '../../project-references/project-references.schema.js';
import {
  BOX_TYPES,
  BUILD_TYPES,
  CASTELLATED_EDGE_COUNTS,
  DELIVERY_FORMATS,
  FAB_PRODUCT_TYPES,
  MARK_ON_PCB_OPTIONS,
  PRESS_FIT_HOLE_OPTIONS,
  SHIPPING_SPEEDS,
  X_OUT_BOARD_OPTIONS,
} from '../fab.constants.js';
import { z } from '../../../shared/zod.js';
import { numberEnum } from './common.number.js';

/**
 * The shapes every material arm shares, plus the two sub-object idioms reused across
 * them. Anything whose OPTION SET varies by substrate lives in that material's own file
 * instead — see the six siblings.
 *
 * Two companions split off by concern: common.number.ts (numeric option sets) and
 * common.rules.ts (cross-field rules). This file holds the shared Zod shapes.
 *
 * Every group here is a `strictObject`, and so is each arm (fab-schemas/index.ts). Both
 * levels matter: a strict group rejects an option the material doesn't offer, and a
 * strict arm rejects a whole GROUP it doesn't have. Without the second, sending
 * `edgeAndMechanical` on a Copper board would be silently dropped rather than refused.
 */

// --- Reusable sub-object idioms ---------------------------------------------

/**
 * A feature that carries a detail only when it is switched on. Discriminated rather
 * than "boolean + optional sibling" so "castellated holes with no edge count" and "an
 * edge count on a board without castellation" are both unrepresentable, not merely
 * discouraged. Same discipline as assembly's boardFeatureSchema.
 */
export const castellatedHolesSchema = z
  .discriminatedUnion('present', [
    z.strictObject({ present: z.literal(false) }),
    z.strictObject({
      present: z.literal(true),
      // How many of the board's edges are castellated.
      edges: numberEnum(CASTELLATED_EDGE_COUNTS),
    }),
  ])
  .default({ present: false });

/**
 * Backdrilling — drilling out the unused stub of a plated via. The drawing that
 * specifies it can't linger on a board that isn't backdrilled.
 *
 * The drawing itself is not accepted yet: it is an uploaded file, and this repo takes
 * file IDs rather than S3 keys, so it needs an `UPLOAD_CONFIGS` entry first (docs/15
 * §11.1 Q5). Adding `drawingFileId` here later is additive.
 */
export const backdrillSchema = z
  .discriminatedUnion('enabled', [
    z.strictObject({ enabled: z.literal(false) }),
    z.strictObject({ enabled: z.literal(true) }),
  ])
  .default({ enabled: false });

// --- Packaging & handling ----------------------------------------------------

/**
 * The Packaging & Handling section. Identical for four of the six materials, so it is
 * defined once here and the two exceptions derive from it (Flex omits `xOutBoard`,
 * Copper and Flex widen `markOnPcb`) rather than being retyped.
 *
 * Panel dimensions live here, with the delivery format that requires them, because they
 * are meaningless without it — which also keeps that cross-field rule inside one group.
 */
export const packagingBaseSchema = z.strictObject({
  paperBetweenPcbs: z.boolean().default(false),
  boxType: z.enum(BOX_TYPES).default('blank_box'),
  deliveryFormat: z.enum(DELIVERY_FORMATS).default('single_pcb'),
  panelRow: z.number().int().positive().optional(),
  panelColumn: z.number().int().positive().optional(),
  xOutBoard: z.enum(X_OUT_BOARD_OPTIONS).optional(),
  markOnPcb: z.enum(MARK_ON_PCB_OPTIONS).default('remove_mark'),
  shippingSpeed: z.enum(SHIPPING_SPEEDS).default('standard'),
  // Free text the fab line reads — the reference's `pcbRemark`.
  remarks: z.string().trim().max(2000).optional(),
});

/** Flex has no X-out board option; the reference's Flex schema never had the field. */
export const flexPackagingSchema = packagingBaseSchema.omit({ xOutBoard: true });

// --- Order preferences -------------------------------------------------------

/**
 * The project/order header — the only group whose shape is the same for all six
 * materials, so there is one schema rather than six.
 */
export const orderPreferencesSchema = z.strictObject({
  productType: z.enum(FAB_PRODUCT_TYPES).default('industrial_consumer_electronics'),
  destinationCountry: z.string().trim().min(1).max(100).default('India'),
  /**
   * "Confirm production file before manufacturing" — the fab sends the panelised
   * production file for the customer's sign-off before any board is cut.
   *
   * Lives here rather than in a per-material group because it applies to every
   * substrate, and this is the only group all six arms share: one declaration instead
   * of six. It sits next to `stencilRequired` because both are pre-production add-on
   * services rather than properties of the board.
   *
   * Defaults to false: sign-off inserts a wait for the customer's reply, so it is opt-in.
   */
  confirmProductionFile: z.boolean().default(false),
});

// --- Fields shared by every arm ----------------------------------------------

/**
 * Spread into all six arms. These are project-level facts, not board physics: the same
 * shape whatever the substrate.
 *
 * `pcbQuantity` is here rather than in each material's spec because it is a column on
 * fab_projects (universal, listed, and multiplied by at quote time). The multiple-of-5
 * rule is a manufacturing constraint, not a vendor quirk — a partial panel isn't
 * orderable from anyone.
 */
export const commonProjectFields = {
  name: z.string().trim().min(1).max(200),
  // `nullish`, not `optional`: a stored project always HAS the column, holding NULL
  // when unset, and the response returns `description: null` rather than omitting the
  // key — matching what sourcing_projects and assembly_projects already return. Accepting
  // an explicit null on the way in is what lets that value round-trip.
  description: z.string().trim().max(2000).nullish(),
  buildType: z.enum(BUILD_TYPES).optional(),
  pcbQuantity: z.number().int().positive().multipleOf(5),
  // Already-uploaded archives, by id. The upload pipeline (POST /uploads, fileType
  // gerber) returns these; the request never carries bytes or S3 keys.
  gerberFileIds: z.array(z.string().uuid()).min(1).max(5),
  /*
   * Optionally link the new project to one the caller already owns (docs/43 §8). A convenience
   * on top of `POST /projects/:projectId/references`, not a second way of doing it — both call
   * the same service.
   *
   * Here in the shared field bag rather than in each substrate arm: the create request is a
   * discriminated union of six, and a field that has nothing to do with the board material
   * belongs where the other six-way-identical fields already live.
   *
   * Validated BEFORE the project is created, so naming a project you do not own is a 404 and
   * not a project you did not ask for.
   */
  referencedProjectId: referencedProjectIdField,
  orderPreferences: orderPreferencesSchema,
};

/** Press-fit holes — offered on FR-4 only, but the option set is worth naming once. */
export const pressFitHoleSchema = z.enum(PRESS_FIT_HOLE_OPTIONS).default('none');
