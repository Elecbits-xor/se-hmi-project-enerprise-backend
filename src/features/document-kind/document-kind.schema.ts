import {
  DOCUMENT_KIND_DESCRIPTION_MAX_LENGTH,
  DOCUMENT_KIND_NAME_MAX_LENGTH,
  DOCUMENT_KIND_STATUSES,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import { documentKindCodeOf } from './document-kind.code.js';

/**
 * Request and response schemas for the platform-wide document kinds.
 *
 * `code` is accepted nowhere: it is derived from the name (`documentKindCodeOf`), so there is no
 * field to supply one in and none to edit it with afterwards — files are filtered by it.
 */

/** A name has to survive being slugged into a code, which 'Test report' does and '###' does not. */
const nameSchema = z
  .string()
  .trim()
  .min(1)
  .max(DOCUMENT_KIND_NAME_MAX_LENGTH)
  .refine(
    (name) => documentKindCodeOf(name).length > 0,
    'Name must contain at least one letter or digit',
  );

const descriptionSchema = z.string().trim().max(DOCUMENT_KIND_DESCRIPTION_MAX_LENGTH);

/** Add a kind (platform). */
export const createDocumentKindSchema = z
  .object({
    name: nameSchema,
    description: descriptionSchema.optional(),
  })
  .strict();

/**
 * Edit a kind (platform). `name` is NOT here and is refused as an unknown field: the code is
 * derived from it and files are filtered by the code, so a rename would either move the code
 * under them or leave a kind whose name and code disagree. A wrong kind is disabled, not renamed.
 *
 * What can be corrected is the help line, and `status`, which is how a kind leaves the picker.
 */
export const updateDocumentKindSchema = z
  .object({
    // Nullable on purpose: `null` clears the help line, which `optional()` alone cannot express.
    description: descriptionSchema.nullish(),
    status: z.enum(DOCUMENT_KIND_STATUSES).optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: 'At least one field must be provided',
  });

/** List the kinds (platform). A short list, so the default page is all of it. */
export const listDocumentKindsQuerySchema = z.object({
  status: z.enum(DOCUMENT_KIND_STATUSES).optional(),
  // Over the name and the code, case-insensitively.
  search: z.string().trim().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(200),
  offset: z.coerce.number().int().min(0).default(0),
});

/** List the kinds (neutral). No `status`: an organization sees the active ones it may pick. */
export const listActiveDocumentKindsQuerySchema = listDocumentKindsQuerySchema.omit({
  status: true,
});

export type CreateDocumentKindInput = z.infer<typeof createDocumentKindSchema>;
export type UpdateDocumentKindInput = z.infer<typeof updateDocumentKindSchema>;
export type ListDocumentKindsQuery = z.infer<typeof listDocumentKindsQuerySchema>;
export type ListActiveDocumentKindsQuery = z.infer<
  typeof listActiveDocumentKindsQuerySchema
>;

// --- Responses --------------------------------------------------------------

/** One document kind. */
export const documentKindSchema = z
  .object({
    id: z.string().uuid(),
    // Derived from the name and immutable: 'Test report' -> `test_report`. What files filter by.
    code: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    status: z.enum(DOCUMENT_KIND_STATUSES),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('DocumentKind');

export const documentKindListSchema = z
  .object({
    documentKinds: z.array(documentKindSchema),
    pagination: z.object({
      total: z.number().int(),
      limit: z.number().int(),
      offset: z.number().int(),
    }),
  })
  .openapi('DocumentKindList');
