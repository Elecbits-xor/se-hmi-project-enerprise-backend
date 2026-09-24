import {
  MSL_DESCRIPTION_MAX_LENGTH,
  MSL_FLOOR_LIFE_MAX_LENGTH,
  MSL_LEVEL_STATUSES,
  MSL_NAME_MAX_LENGTH,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import { mslCodeOf } from './msl.code.js';

/**
 * Request and response schemas for the platform-wide MSL list.
 *
 * `code` is accepted nowhere: it is derived from the name (`mslCodeOf`), so there is no field to
 * supply one in and none to edit it with afterwards — components resolve through it.
 */

/** A name has to survive being slugged into a code, which 'MSL 3' does and '###' does not. */
const nameSchema = z
  .string()
  .trim()
  .min(1)
  .max(MSL_NAME_MAX_LENGTH)
  .refine(
    (name) => mslCodeOf(name).length > 'msl-'.length,
    'Name must contain at least one letter or digit',
  );

const floorLifeSchema = z.string().trim().min(1).max(MSL_FLOOR_LIFE_MAX_LENGTH);
const descriptionSchema = z.string().trim().max(MSL_DESCRIPTION_MAX_LENGTH);

/**
 * Create a level (platform). Rare by design — the standard defines the set, and the seed already
 * carries it. Here for the day J-STD-020 gains one.
 */
export const createMslLevelSchema = z
  .object({
    name: nameSchema,
    floorLife: floorLifeSchema,
    description: descriptionSchema.optional(),
  })
  .strict();

/**
 * Edit a level (platform). `name` is NOT here and is refused as an unknown field: the code is
 * derived from it and components resolve through the code, so a rename would either move the code
 * under them or leave a level whose name and code disagree. A wrong level is disabled, not renamed.
 *
 * What can be corrected is the wording — a floor life or a help line — and `status`, which is how
 * a level leaves the picker.
 */
export const updateMslLevelSchema = z
  .object({
    floorLife: floorLifeSchema.optional(),
    // Nullable on purpose: `null` clears the help line, which `optional()` alone cannot express.
    description: descriptionSchema.nullish(),
    status: z.enum(MSL_LEVEL_STATUSES).optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: 'At least one field must be provided',
  });

/** List the levels (platform). Nine rows today, so the default page is all of them. */
export const listMslLevelsQuerySchema = z.object({
  status: z.enum(MSL_LEVEL_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(200),
  offset: z.coerce.number().int().min(0).default(0),
});

/** List the levels (neutral). No `status`: an organization sees the active ones it may pick. */
export const listActiveMslLevelsQuerySchema = listMslLevelsQuerySchema.omit({
  status: true,
});

export type CreateMslLevelInput = z.infer<typeof createMslLevelSchema>;
export type UpdateMslLevelInput = z.infer<typeof updateMslLevelSchema>;
export type ListMslLevelsQuery = z.infer<typeof listMslLevelsQuerySchema>;
export type ListActiveMslLevelsQuery = z.infer<typeof listActiveMslLevelsQuerySchema>;

// --- Responses --------------------------------------------------------------

/** One moisture sensitivity level. */
export const mslLevelSchema = z
  .object({
    id: z.string().uuid(),
    // Derived from the name and immutable: 'MSL 5A' -> `msl-5a`. What a component resolves through.
    code: z.string(),
    name: z.string(),
    // How long the part may stay out of the dry bag at ≤30 °C / 60% RH.
    floorLife: z.string(),
    description: z.string().nullable(),
    status: z.enum(MSL_LEVEL_STATUSES),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('MslLevel');

export const mslLevelListSchema = z
  .object({
    mslLevels: z.array(mslLevelSchema),
    pagination: z.object({
      total: z.number().int(),
      limit: z.number().int(),
      offset: z.number().int(),
    }),
  })
  .openapi('MslLevelList');
