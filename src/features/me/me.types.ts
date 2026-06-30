import type { Role } from '../../shared/constants/constants.js';

/**
 * `/me` response types — the authenticated user's profile and the organizations
 * they belong to. The client uses `memberships[].orgId` for subsequent
 * `/orgs/:orgId/...` calls and shows `orgName`/`role` in the UI.
 */
export interface MembershipSummary {
  orgId: string;
  orgName: string;
  orgSlug: string;
  role: Role;
}

export interface MeProfile {
  id: string;
  email: string;
  fullName: string | null;
  emailVerifiedAt: string | null; // ISO timestamp or null
  memberships: MembershipSummary[];
}
