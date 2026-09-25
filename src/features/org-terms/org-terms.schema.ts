import {
  ORG_TERMS_CONTENT_MAX_LENGTH,
  ORG_TERMS_STATUSES,
  ORG_TERMS_TITLE_MAX_LENGTH,
  ORG_TERMS_KINDS,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';

/**
 * Request and response schemas for an org's terms & conditions.
 *
 * `kind` appears in NO request. It is derived from the portal the call arrives through — customer
 * means `purchase`, vendor means `sales` — so a body cannot contradict the path it was sent to,
 * and there is no check to write for the case where it does. See note 59 §3.1.
 */

const titleSchema = z.string().trim().min(1).max(ORG_TERMS_TITLE_MAX_LENGTH);

/**
 * The body, bounded BEFORE sanitising. The post-sanitise length is checked in the service, because
 * only the sanitiser knows what survives — this bound exists so a megabyte of markup is rejected
 * at the boundary rather than parsed first.
 */
const contentSchema = z
  .string()
  .min(1)
  .max(ORG_TERMS_CONTENT_MAX_LENGTH * 2);

/**
 * A plain calendar date. Not `.datetime()`: this is the date printed on the document, and an
 * instant would carry a timezone that would shift it across a day boundary for some reader.
 */
const effectiveDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');

/** Create a set. `isDefault` is optional — the first set of a kind is made default anyway. */
export const createOrgTermsSchema = z
  .object({
    title: titleSchema,
    content: contentSchema,
    effectiveDate: effectiveDateSchema.nullish(),
    isDefault: z.boolean().optional(),
  })
  .strict()
  .openapi('CreateOrgTerms');

/**
 * Update a set — and retire one, and promote one. All three are this request.
 *
 * `status` is here because retirement IS an edit: nothing is deleted, so `disabled` is how a set
 * leaves the picker, and `active` brings it back. `kind` is absent by design: a set written as
 * purchase terms does not become sales terms, and `.strict()` refuses the field rather than
 * ignoring it.
 */
export const updateOrgTermsSchema = z
  .object({
    title: titleSchema.optional(),
    content: contentSchema.optional(),
    // Nullable on purpose: `null` clears the printed date, which `optional()` alone cannot say.
    effectiveDate: effectiveDateSchema.nullish(),
    isDefault: z.boolean().optional(),
    status: z.enum(ORG_TERMS_STATUSES).optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: 'At least one field must be provided',
  })
  .openapi('UpdateOrgTerms');

/**
 * List the org's sets for this portal's kind.
 *
 * **Defaults to ACTIVE**, and the default is the safety: this list is what a picker offers, so a
 * screen that forgets the filter must not quietly start offering retired sets.
 *
 * `all` is the third value, and it exists because the management section genuinely needs one call
 * that returns everything — without it a screen showing live and retired sets together has to make
 * two requests and merge them. It is not a status a row can hold; it means "do not filter".
 */
export const listOrgTermsQuerySchema = z.object({
  status: z
    .enum([...ORG_TERMS_STATUSES, 'all'])
    .optional()
    .default('active'),
});

export type CreateOrgTermsInput = z.infer<typeof createOrgTermsSchema>;
export type UpdateOrgTermsInput = z.infer<typeof updateOrgTermsSchema>;
export type ListOrgTermsQuery = z.infer<typeof listOrgTermsQuerySchema>;

// --- Responses --------------------------------------------------------------

export const orgTermsSchema = z
  .object({
    id: z.string().uuid(),
    kind: z.enum(ORG_TERMS_KINDS),
    title: z.string(),
    // `YYYY-MM-DD`, or null when the org printed no date.
    effectiveDate: z.string().nullable(),
    // Sanitised HTML — safe to render as-is, which is the whole point of cleaning it on write.
    content: z.string(),
    isDefault: z.boolean(),
    status: z.enum(ORG_TERMS_STATUSES),
    createdAt: z.string().datetime(),
    // What the section shows as "last updated". Every edit bumps it.
    updatedAt: z.string().datetime(),
  })
  .openapi('OrgTerms');

export const orgTermsListSchema = z
  .object({ terms: z.array(orgTermsSchema) })
  .openapi('OrgTermsList');
