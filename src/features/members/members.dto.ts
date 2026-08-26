import type { MemberRow } from './members.repository.js';
import type { OrgMember } from './members.schema.js';

/** Pure row -> response mapper for the org roster. */
export const toOrgMember = (r: MemberRow): OrgMember => ({
  membershipId: r.membershipId,
  role: r.role,
  portalType: r.portalType,
  user: {
    id: r.userId,
    name: r.userName,
    email: r.userEmail,
    isActive: r.userIsActive,
  },
  createdAt: r.createdAt.toISOString(),
});
