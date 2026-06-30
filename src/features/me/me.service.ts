import createError from 'http-errors';
import type { MeRepository } from './me.repository.js';
import type { MeProfile } from './me.types.js';

/**
 * `/me` business logic. Assembles the caller's profile and memberships.
 * Factory function (functions + DI, no classes).
 */
export const createMeService = (deps: { repo: MeRepository }) => {
  const { repo } = deps;

  const getProfile = async (userId: string): Promise<MeProfile> => {
    const user = await repo.findUserById(userId);
    // The token verified but the row is gone — treat as not found.
    if (!user) throw createError(404, 'User not found');

    const memberships = await repo.findMemberships(userId);

    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName ?? null,
      emailVerifiedAt: user.emailVerifiedAt?.toISOString() ?? null,
      memberships,
    };
  };

  return { getProfile };
};

export type MeService = ReturnType<typeof createMeService>;
