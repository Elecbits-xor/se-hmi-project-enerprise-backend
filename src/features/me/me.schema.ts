import { z } from '../../shared/zod.js';
import { PORTAL_TYPES } from '../../shared/constants/constants.js';

/**
 * `/me` response schemas (Zod). Single source for the OpenAPI docs and the TS
 * types in me.types.ts.
 */

// Keyed by (orgId, portalType), not orgId: the same org appears once per face, each
// with its own role. A client mapping these by orgId alone silently drops one.
export const membershipSummarySchema = z
  .object({
    orgId: z.string().uuid(),
    orgName: z.string(),
    // Stable where the name is not: the client recognises the platform org (Elecbits) by it to
    // offer its operator-only screens. An affordance only; every such route checks it again.
    orgSlug: z.string(),
    portalType: z.enum(PORTAL_TYPES),
    // The membership's role LABEL, free text. `owner` is the one value that grants anything
    // by itself (every check is bypassed); other access comes from the permission tables.
    role: z.string(),
    // The org's admin-portal switch — an org-level value, so it repeats on each of the org's
    // faces. Not access on its own: admin also needs both faces' memberships.
    adminPortalEnabled: z.boolean(),
    // Vendor-only: `vendor_profiles.vendor_verified` for this org, so the client can keep an
    // unverified vendor on the onboarding page. Present only on vendor faces (absent for
    // customer/platform), and false for a vendor that has no profile row yet.
    kycVerified: z.boolean().optional(),
  })
  .openapi('MembershipSummary');

export const meProfileSchema = z
  .object({
    id: z.string().uuid(),
    email: z.string().email(),
    fullName: z.string().nullable(),
    emailVerifiedAt: z.string().datetime().nullable(),
    // TOTP MFA on/off, read live from Cognito (the source of truth). Best-effort: false if the
    // status can't be fetched.
    mfaEnabled: z.boolean(),
    memberships: z.array(membershipSummarySchema),
  })
  .openapi('MeProfile');

/** Editable profile fields. Email is the Cognito identity and isn't changed here. */
export const updateProfileSchema = z
  .object({ fullName: z.string().trim().min(1).max(200) })
  .strict()
  .openapi('UpdateProfile');

export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;
