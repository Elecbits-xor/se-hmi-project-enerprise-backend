import { PORTAL_TYPES } from '../../shared/constants/constants.js';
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
    // Whether the admin console is on for it — what the platform's switch reads and flips.
    adminPortalEnabled: z.boolean(),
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

// --- Own-org profile (the customer "Company" tab) ---------------------------

// The editable company-profile fields. `name` and `slug` are intentionally absent
// and NOT editable here: `slug` is derived from `name` and is the signup dedupe key
// (and is looked up by fixed value for auto-connection), so letting either drift risks
// silent breakage — renaming an org is a deliberate, separate operation, not a profile
// edit. All fields are free text — the picklists (industry, turnover, legal entity)
// live in the client, so new options need no migration.
const orgProfileFields = {
  legalEntity: z.string().trim().max(100).nullish(),
  industry: z.string().trim().max(100).nullish(),
  website: z.string().trim().max(300).nullish(),
  description: z.string().trim().max(2000).nullish(),
  annualTurnover: z.string().trim().max(50).nullish(),
};

// PATCH: any subset of the editable fields; `.strict()` rejects unknown keys (so a
// client can't try to set slug/id). An empty body is a no-op that returns the org.
export const updateOrgProfileSchema = z
  .object(orgProfileFields)
  .partial()
  .strict()
  .openapi('UpdateOrgProfile');

export type UpdateOrgProfileInput = z.infer<typeof updateOrgProfileSchema>;

/**
 * Create a new organization for the authenticated caller (they become its owner on the
 * portal they call through). Only the name here — company profile is filled later via PATCH.
 * No email/password: unlike signup, the account already exists.
 */
export const createOrgSchema = z
  .object({ name: z.string().trim().min(1).max(200) })
  .strict()
  .openapi('CreateOrg');

export type CreateOrgInput = z.infer<typeof createOrgSchema>;

/** The membership created when an owner enables a second face (vendor/customer) on their org. */
export const enabledFaceSchema = z
  .object({
    membershipId: z.string().uuid(),
    orgId: z.string().uuid(),
    portalType: z.enum(PORTAL_TYPES),
    role: z.string(),
  })
  .openapi('EnabledFace');

export type EnabledFace = z.infer<typeof enabledFaceSchema>;

/** The caller's own organization profile. */
export const orgProfileSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string(),
    slug: z.string(),
    legalEntity: z.string().nullable(),
    industry: z.string().nullable(),
    website: z.string().nullable(),
    description: z.string().nullable(),
    annualTurnover: z.string().nullable(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('OrgProfile');

export type OrgProfile = z.infer<typeof orgProfileSchema>;

// --- Admin portal switch (platform) -----------------------------------------

/**
 * Turn the admin console on or off for an org. Off is always allowed; on is refused unless the
 * org holds both a customer and a vendor membership (see the service), since the console exists
 * to work both faces of one company from one door.
 */
export const setAdminPortalSchema = z
  .object({
    enabled: z.boolean(),
  })
  .strict()
  .openapi('SetAdminPortal');

export type SetAdminPortalInput = z.infer<typeof setAdminPortalSchema>;

/** The org's admin-console switch after the change. */
export const adminPortalStatusSchema = z
  .object({
    orgId: z.string().uuid(),
    adminPortalEnabled: z.boolean(),
  })
  .openapi('AdminPortalStatus');

export type AdminPortalStatus = z.infer<typeof adminPortalStatusSchema>;
