import { z } from '../../shared/zod.js';
import { PORTAL_TYPES, ROLES } from '../../shared/constants/constants.js';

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
    orgSlug: z.string(),
    portalType: z.enum(PORTAL_TYPES),
    role: z.enum(ROLES),
    // Vendor-only: whether the vendor's KYC has been verified by the platform, so the client
    // can keep an unverified vendor on the onboarding page. Present only on vendor faces
    // (absent for customer/platform). Hardcoded false for now — not yet derived from
    // vendor_profiles.verification_status.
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
