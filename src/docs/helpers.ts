import type { ZodType } from 'zod';
import { z } from '../shared/zod.js';

/**
 * Small helpers shared by the per-feature OpenAPI registrations. Request and
 * response schemas are plain Zod, so the docs are generated from the same
 * schemas used at runtime — nothing is hand-written twice.
 */

/**
 * `?forOrgId=` on the customer routes the admin console creates projects through (uploads, BOM
 * files, the sourcing and fabrication creates). See `actForCustomer`.
 */
export const actForCustomerQuery = z.object({
  forOrgId: z
    .string()
    .uuid()
    .optional()
    .openapi({
      description:
        'Admin console only: act for this customer org instead of the org in the path. The ' +
        'path org must have the admin console on and an active link to the customer, or 403. ' +
        'The work lands under the customer org with no creator recorded.',
    }),
});

/** The standard error envelope returned by the central error handler. */
export const apiErrorSchema = z
  .object({
    error: z.object({
      message: z.string(),
      code: z.string(),
      // Present only on the rejections whose answer is a list rather than a sentence
      // (e.g. the sections a Box Build submit is still missing). Shape varies by
      // endpoint; the endpoint that sets it documents it.
      details: z.unknown().optional(),
    }),
    requestId: z.string(),
  })
  .openapi('ErrorResponse');

/** A JSON request body for `registerPath({ request: { body } })`. */
export const jsonBody = (schema: ZodType) => ({
  required: true,
  content: { 'application/json': { schema } },
});

/** A JSON response entry for `registerPath({ responses })`. */
export const jsonResponse = (description: string, schema: ZodType) => ({
  description,
  content: { 'application/json': { schema } },
});

/** An error response (uses the shared envelope, emitted as a `$ref`). */
export const errorResponse = (description: string) => jsonResponse(description, apiErrorSchema);
