import type { UserRow } from './me.repository.js';
import type { MeProfile, MembershipSummary } from './me.types.js';

/**
 * Row -> response DTO mapper for `/me`. Pure, no I/O — assembles the user row and
 * their (already-shaped) membership summaries into the `MeProfile` response.
 */
export const toMeProfile = (
  user: UserRow,
  memberships: MembershipSummary[],
  mfaEnabled: boolean,
): MeProfile => ({
  id: user.id,
  email: user.email,
  fullName: user.fullName ?? null,
  emailVerifiedAt: user.emailVerifiedAt?.toISOString() ?? null,
  mfaEnabled,
  memberships,
});
