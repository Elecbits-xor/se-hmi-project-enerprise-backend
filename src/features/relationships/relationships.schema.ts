import { z } from '../../shared/zod.js';
import { RELATIONSHIP_STATUSES } from '../../shared/constants/constants.js';

/**
 * Request + response schemas for the relationships routes (Zod) — the `org_relationships`
 * resource itself: each face's view of its partners (a customer's vendors, a vendor's
 * customers) and the removal of a link. Forming a link is not here; it happens when a partner
 * invite is accepted (features/org-invites).
 * Both request and response are Zod so the docs and TS types can't drift.
 */

/**
 * Query for a partner list — the customer's vendors or the vendor's customers; one shape
 * serves both, since only the side being read differs. `search` is a case-insensitive
 * substring over the partner org's name/slug. `limit`/`offset` arrive as strings, so they're
 * coerced and bounded so a caller can't ask for everything at once.
 *
 * There is no `status` filter: a link is either 'active' or 'removed', and removed partners
 * are soft-deleted and never listed — so the only value a filter could take is the one the
 * list already returns. Offering it would document a parameter that changes nothing.
 */
export const listPartnersQuerySchema = z.object({
  search: z.string().trim().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export type ListPartnersQuery = z.infer<typeof listPartnersQuerySchema>;

/** One vendor as the customer sees it: the relationship's state plus the vendor org. */
export const vendorRelationshipSchema = z
  .object({
    relationshipId: z.string().uuid(),
    status: z.enum(RELATIONSHIP_STATUSES),
    vendor: z.object({
      id: z.string().uuid(),
      name: z.string(),
      slug: z.string(),
    }),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('VendorRelationship');

export type VendorRelationship = z.infer<typeof vendorRelationshipSchema>;

/** A page of the customer's vendors plus the paging envelope (same shape as the org list). */
export const vendorListSchema = z
  .object({
    vendors: z.array(vendorRelationshipSchema),
    pagination: z.object({
      total: z.number().int(), // total matching the filter, across all pages
      limit: z.number().int(),
      offset: z.number().int(),
    }),
  })
  .openapi('VendorList');

export type VendorList = z.infer<typeof vendorListSchema>;

/** One customer as the vendor sees it: the same link, read from the other end. Its own shape
 *  rather than a shared "partner" one, so each face's response names what it is holding. */
export const customerRelationshipSchema = z
  .object({
    relationshipId: z.string().uuid(),
    status: z.enum(RELATIONSHIP_STATUSES),
    customer: z.object({
      id: z.string().uuid(),
      name: z.string(),
      slug: z.string(),
    }),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('CustomerRelationship');

export type CustomerRelationship = z.infer<typeof customerRelationshipSchema>;

/** A page of the vendor's customers plus the paging envelope. */
export const customerListSchema = z
  .object({
    customers: z.array(customerRelationshipSchema),
    pagination: z.object({
      total: z.number().int(),
      limit: z.number().int(),
      offset: z.number().int(),
    }),
  })
  .openapi('CustomerList');

export type CustomerList = z.infer<typeof customerListSchema>;
