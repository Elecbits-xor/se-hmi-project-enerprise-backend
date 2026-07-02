import type { z } from 'zod';
import type { meProfileSchema, membershipSummarySchema } from './me.schema.js';

/**
 * `/me` response types — inferred from the Zod schemas so types, runtime shapes,
 * and the OpenAPI docs share one definition. The client uses
 * `memberships[].orgId` for subsequent `/orgs/:orgId/...` calls.
 */
export type MembershipSummary = z.infer<typeof membershipSummarySchema>;
export type MeProfile = z.infer<typeof meProfileSchema>;
