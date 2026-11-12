import { PORTAL_TYPES } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';

/**
 * Platform-side user directory (god-mode). Schemas for the cross-tenant user list — request
 * query + paged response, both Zod so the docs can't drift from the code.
 */

/**
 * Query params for the platform user list. Same paging shape as the platform org list: an
 * optional case-insensitive `search` over email, full name and the name of any org the user
 * belongs to; `sort` by the user's `created_at`; bounded `limit`/`offset`. With no `search`
 * it returns every user, one default-sized page at a time.
 */
export const listPlatformUsersQuerySchema = z.object({
  search: z.string().trim().optional(),
  sort: z.enum(['asc', 'desc']).default('desc'),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export type ListPlatformUsersQuery = z.infer<typeof listPlatformUsersQuerySchema>;

/** One face a user holds in one org. */
export const platformUserMembershipSchema = z
  .object({
    id: z.string().uuid(),
    portalType: z.enum(PORTAL_TYPES),
    role: z.string(),
    createdAt: z.string().datetime(),
    organization: z.object({
      id: z.string().uuid(),
      name: z.string(),
      slug: z.string(),
    }),
  })
  .openapi('PlatformUserMembership');

export type PlatformUserMembership = z.infer<typeof platformUserMembershipSchema>;

/** A user as the platform sees them: identity plus every membership they hold. */
export const platformUserSchema = z
  .object({
    id: z.string().uuid(),
    email: z.string(),
    fullName: z.string().nullable(),
    isActive: z.boolean(),
    memberships: z.array(platformUserMembershipSchema),
  })
  .openapi('PlatformUser');

export type PlatformUser = z.infer<typeof platformUserSchema>;

/** A page of users plus the paging envelope (same shape as the platform org list). */
export const platformUserListSchema = z
  .object({
    users: z.array(platformUserSchema),
    pagination: z.object({
      total: z.number().int(), // total matching the filter, across all pages
      limit: z.number().int(),
      offset: z.number().int(),
    }),
  })
  .openapi('PlatformUserList');

export type PlatformUserList = z.infer<typeof platformUserListSchema>;
