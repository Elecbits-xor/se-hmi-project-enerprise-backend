import { z } from '../../shared/zod.js';
import {
  LISTABLE_RELATIONSHIP_STATUSES,
  RELATIONSHIP_STATUSES,
} from '../../shared/constants/constants.js';

/**
 * Request + response schemas for the relationships routes (Zod). Today: the customer's
 * view of its vendors (a page of org_relationships where the caller is the customer,
 * joined to the vendor org). Both request and response are Zod so the docs and TS types
 * can't drift.
 */

/**
 * Query for the customer's vendor list. `search` is a case-insensitive substring over the
 * vendor org's name/slug; `status` narrows to one lifecycle state. The filter uses
 * LISTABLE_RELATIONSHIP_STATUSES (no 'removed'), so 'removed' is excluded at the TYPE level
 * too — removed vendors are soft-deleted and never listed, and the repo excludes them by
 * default. `limit`/`offset` arrive as strings, so they're coerced and bounded so a caller
 * can't ask for everything at once.
 */
export const listVendorsQuerySchema = z.object({
  search: z.string().trim().optional(),
  status: z.enum(LISTABLE_RELATIONSHIP_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export type ListVendorsQuery = z.infer<typeof listVendorsQuerySchema>;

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
