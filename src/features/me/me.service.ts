import createError from 'http-errors';
import type { PortalType } from '../../shared/constants/constants.js';
import { toMeProfile } from './me.dto.js';
import type { MeRepository } from './me.repository.js';
import type { MeProfile } from './me.types.js';

/**
 * `/me` business logic. Assembles the caller's profile and memberships.
 * Factory function (functions + DI, no classes).
 */
export const createMeService = (deps: { repo: MeRepository }) => {
  const { repo } = deps;

  /**
   * The identity is portal-agnostic (one human, one login) but the memberships
   * are not — `portalType` comes from the route's bound portal, so each front
   * door answers only for the face it belongs to.
   */
  const getProfile = async (
    userId: string,
    portalType: PortalType,
  ): Promise<MeProfile> => {
    const user = await repo.findUserById(userId);
    // The token verified but the row is gone — treat as not found.
    if (!user) throw createError(404, 'User not found');

    const memberships = await repo.findMemberships(userId, portalType);
    return toMeProfile(user, memberships);
  };

  return { getProfile };
};

export type MeService = ReturnType<typeof createMeService>;
