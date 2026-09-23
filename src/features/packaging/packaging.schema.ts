import {
  PACKAGING_DESCRIPTION_MAX_LENGTH,
  PACKAGING_NAME_MAX_LENGTH,
  PACKAGING_STATUSES,
  PACKAGING_SYMBOL_MAX_LENGTH,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import { packagingSlugOf } from './packaging.code.js';

/**
 * Request and response schemas for the platform-wide packaging list.
 *
 * `code` is accepted nowhere: it is derived from the name inside the create path
 * (`packagingCodeOf`), so there is no field to supply one in and none to edit it with afterwards.
 */

/**
 * A name has to survive being slugged into a code, which 'Reel' does and '###' does not. Checking
 * it here rather than letting the insert fail turns an opaque constraint violation into a sentence
 * that says what is wrong with the name.
 */
const nameSchema = z
  .string()
  .trim()
  .min(1)
  .max(PACKAGING_NAME_MAX_LENGTH)
  .refine(
    (name) => packagingSlugOf(name).length > 0,
    'Name must contain at least one letter or digit',
  );

/**
 * What is printed where the form is named in running text — "10000 pcs on 2 reels". Optional on
 * create: left out, it is the name lower-cased, which is the right answer almost always.
 */
const symbolSchema = z.string().trim().min(1).max(PACKAGING_SYMBOL_MAX_LENGTH);

const descriptionSchema = z.string().trim().max(PACKAGING_DESCRIPTION_MAX_LENGTH);

/** Create a packaging (platform). Only the name is required — the code and symbol follow it. */
export const createPackagingSchema = z
  .object({
    name: nameSchema,
    symbol: symbolSchema.optional(),
    description: descriptionSchema.optional(),
  })
  .strict();

/**
 * Edit a packaging (platform), including retiring and re-enabling it. The code is not editable and
 * does not follow a rename: rows elsewhere will name it.
 */
export const updatePackagingSchema = z
  .object({
    name: nameSchema.optional(),
    symbol: symbolSchema.optional(),
    // Nullable on purpose: `null` clears the help line, which `optional()` alone cannot express.
    description: descriptionSchema.nullish(),
    status: z.enum(PACKAGING_STATUSES).optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: 'At least one field must be provided',
  });

/**
 * List the packagings (platform). Ordered by name — this is a picker someone scans with their
 * eyes, and the default page takes the whole list, which is a handful of rows.
 */
export const listPackagingsQuerySchema = z.object({
  // Matches the code, the name or the symbol — whichever the person has in front of them.
  search: z.string().trim().optional(),
  status: z.enum(PACKAGING_STATUSES).optional(),
  sort: z.enum(['asc', 'desc']).default('asc'),
  limit: z.coerce.number().int().min(1).max(200).default(200),
  offset: z.coerce.number().int().min(0).default(0),
});

/**
 * List the packagings (neutral — any organization). No `status`: an organization sees ACTIVE forms
 * only, because the list is what it picks from, and a retired form is by definition not pickable.
 */
export const listActivePackagingsQuerySchema = listPackagingsQuerySchema.omit({
  status: true,
});

export type CreatePackagingInput = z.infer<typeof createPackagingSchema>;
export type UpdatePackagingInput = z.infer<typeof updatePackagingSchema>;
export type ListPackagingsQuery = z.infer<typeof listPackagingsQuerySchema>;
export type ListActivePackagingsQuery = z.infer<typeof listActivePackagingsQuerySchema>;

// --- Responses --------------------------------------------------------------

/** One form material arrives in. */
export const packagingSchema = z
  .object({
    id: z.string().uuid(),
    // Derived from the name at creation and immutable: 'Cut Tape' -> `pkg-cut-tape`.
    code: z.string(),
    name: z.string(),
    // The name lower-cased unless the platform corrected it — 'reel', printed in running text.
    symbol: z.string(),
    description: z.string().nullable(),
    status: z.enum(PACKAGING_STATUSES),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('Packaging');

export const packagingListSchema = z
  .object({
    packagings: z.array(packagingSchema),
    pagination: z.object({
      total: z.number().int(),
      limit: z.number().int(),
      offset: z.number().int(),
    }),
  })
  .openapi('PackagingList');
