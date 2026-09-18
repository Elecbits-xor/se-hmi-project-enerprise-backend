import createError from 'http-errors';
import type { PortalType, RoleName } from '../../shared/constants/constants.js';
import { toOrgMember } from './members.dto.js';
import type { MembersRepository } from './members.repository.js';
import type { OrgMember } from './members.schema.js';

/**
 * Members business logic — the org roster and its owner-only management. Functions + DI. The
 * portal is the caller's own face (the tree bound it), so an owner only ever sees/touches
 * members of that face. The atomic last-owner guard lives in the repository's transaction.
 */
export const createMembersService = (deps: { repo: MembersRepository }) => {
  const { repo } = deps;

  const listMembers = async (
    orgId: string,
    portalType: PortalType,
  ): Promise<OrgMember[]> => {
    const rows = await repo.listByOrg(orgId, portalType);
    return rows.map(toOrgMember);
  };

  /**
   * Change a member's role to `admin`, `member` or a custom label. 404 if not this org/portal's
   * member; 409 for the owner, who stops being owner only through a transfer.
   */
  const updateRole = async (
    orgId: string,
    portalType: PortalType,
    membershipId: string,
    role: RoleName,
  ): Promise<OrgMember> => {
    const outcome = await repo.changeRole(orgId, portalType, membershipId, role);
    if ('reason' in outcome) {
      if (outcome.reason === 'not_found') throw createError(404, 'Member not found');
      throw createError(409, "Transfer ownership before changing the owner's role", {
        code: 'LAST_OWNER',
      });
    }
    const member = await repo.findMember(orgId, portalType, membershipId);
    if (!member) throw createError(404, 'Member not found'); // removed in a race
    return toOrgMember(member);
  };

  /**
   * Transfer ownership to a member — the only way into the role. The current owner becomes
   * `admin` (one owner per org face). 404 if not this org/portal's member.
   */
  const makeOwner = async (
    orgId: string,
    portalType: PortalType,
    membershipId: string,
  ): Promise<OrgMember> => {
    const outcome = await repo.makeOwner(orgId, portalType, membershipId);
    if ('reason' in outcome) {
      if (outcome.reason === 'standard_access_missing') {
        // Seeding failure, not a caller error: the former owner would be left with no access.
        throw createError(500, 'The default access group is missing', {
          code: 'STANDARD_ACCESS_MISSING',
        });
      }
      throw createError(404, 'Member not found');
    }
    const member = await repo.findMember(orgId, portalType, membershipId);
    if (!member) throw createError(404, 'Member not found'); // removed in a race
    return toOrgMember(member);
  };

  /** Remove a member. 404 if not this org/portal's member; 409 to remove the last owner. */
  const removeMember = async (
    orgId: string,
    portalType: PortalType,
    membershipId: string,
  ): Promise<void> => {
    const outcome = await repo.remove(orgId, portalType, membershipId);
    if ('reason' in outcome) {
      if (outcome.reason === 'not_found') throw createError(404, 'Member not found');
      throw createError(409, 'Transfer ownership before removing the owner', {
        code: 'LAST_OWNER',
      });
    }
  };

  return { listMembers, updateRole, makeOwner, removeMember };
};

export type MembersService = ReturnType<typeof createMembersService>;
