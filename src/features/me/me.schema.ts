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
  })
  .openapi('MembershipSummary');

export const meProfileSchema = z
  .object({
    id: z.string().uuid(),
    email: z.string().email(),
    fullName: z.string().nullable(),
    emailVerifiedAt: z.string().datetime().nullable(),
    memberships: z.array(membershipSummarySchema),
  })
  .openapi('MeProfile');
