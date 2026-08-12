import { z } from '../../shared/zod.js';

/**
 * Platform-side organization administration (god-mode). These are the schemas for the
 * cross-tenant org list the platform portal exposes — request query + paged response,
 * both Zod so the docs can't drift from the code.
 */

/**
 * Query params for the platform org list. Mirrors the projects list: a case-insensitive
 * substring `search` over name/slug, `sort` by `created_at` (`desc` = newest first, the
 * default), and bounded `limit`/`offset`. Values arrive as strings, so numbers are coerced
 * and capped so a caller can't ask for everything at once. An empty `search` trims to '' and
 * is treated as no filter.
 */
export const listOrganizationsQuerySchema = z.object({
  search: z.string().trim().optional(),
  sort: z.enum(['asc', 'desc']).default('desc'),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export type ListOrganizationsQuery = z.infer<typeof listOrganizationsQuerySchema>;

/** One organization as the platform admin sees it in the list. */
export const organizationSummarySchema = z
  .object({
    id: z.string().uuid(),
    name: z.string(),
    slug: z.string(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('OrganizationSummary');

export type OrganizationSummary = z.infer<typeof organizationSummarySchema>;

/** A page of organizations plus the paging envelope (same shape as the projects list). */
export const organizationListSchema = z
  .object({
    organizations: z.array(organizationSummarySchema),
    pagination: z.object({
      total: z.number().int(), // total matching the filter, across all pages
      limit: z.number().int(),
      offset: z.number().int(),
    }),
  })
  .openapi('OrganizationList');

export type OrganizationList = z.infer<typeof organizationListSchema>;
