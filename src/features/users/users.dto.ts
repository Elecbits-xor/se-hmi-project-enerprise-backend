import type { UserMembershipRow, UserRow } from './users.repository.js';
import type { PlatformUser, PlatformUserMembership } from './users.schema.js';

/**
 * Pure row -> response mappers for the platform user directory. The return types are the
 * `z.infer<>` DTOs, so a schema change fails to compile here until the mapper is updated.
 */

export const toPlatformUserMembership = (
  m: UserMembershipRow,
): PlatformUserMembership => ({
  id: m.id,
  portalType: m.portalType,
  role: m.role,
  createdAt: m.createdAt.toISOString(),
  organization: { id: m.orgId, name: m.orgName, slug: m.orgSlug },
});

/** A user row with its memberships. Credentials (cognitoSub, passwordHash) never leave. */
export const toPlatformUser = (u: UserRow, rows: UserMembershipRow[]): PlatformUser => ({
  id: u.id,
  email: u.email,
  fullName: u.fullName,
  isActive: u.isActive,
  memberships: rows.map(toPlatformUserMembership),
});
