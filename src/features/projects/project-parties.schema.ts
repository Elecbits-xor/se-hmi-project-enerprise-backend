import { z } from '../../shared/zod.js';

/**
 * Who a project belongs to, as every project response names it. Standalone — it imports no
 * kind's schema — so each kind can use it without the projects feature's union importing that
 * kind back in a cycle.
 */

// Inline rather than a named component, so the docs keep its nullability where it is used.
const membershipRefSchema = z.object({
  id: z.string().uuid(),
  // Null when the member never set a name.
  name: z.string().nullable(),
});

/**
 * The customer side of a project: the org that owns it — the buyer, which on a copy is the org
 * that made the copy — and the member of that org who created it. Null when that membership has
 * been removed, or the project was made automatically (a copy).
 */
export const projectCustomerSchema = z
  .object({
    org: z.object({ id: z.string().uuid(), name: z.string() }),
    createdByMembership: membershipRefSchema.nullable(),
  })
  .openapi('ProjectCustomer');
export type ProjectCustomer = z.infer<typeof projectCustomerSchema>;

/**
 * Where a project was copied FROM, for the org that made the copy, or null for an ordinary
 * project. Its `customer` is the end customer the copy was made for.
 *
 * ⚠️ Owner-only. Returned by the customer tree's per-kind GET and never by the vendor RFQ view:
 * the copy is shared with sub-vendors precisely so they do not learn who the end customer is.
 */
export const projectOriginSchema = z
  .object({
    projectId: z.string().uuid(),
    customer: projectCustomerSchema,
  })
  .nullable()
  .openapi('ProjectOrigin');
export type ProjectOrigin = z.infer<typeof projectOriginSchema>;

/** A kind's project as its owner reads it: the shared shape plus where it was copied from. */
export const withProjectOrigin = <T extends z.ZodTypeAny>(schema: T) =>
  z.intersection(schema, z.object({ origin: projectOriginSchema }));
