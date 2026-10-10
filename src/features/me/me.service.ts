import createError from 'http-errors';
import { logger } from '../../config/logger.js';
import { cognitoGetMfaEnabled, cognitoUpdateName } from '../../shared/cognito.js';
import type { PortalType } from '../../shared/constants/constants.js';
import { toMeProfile } from './me.dto.js';
import type { MeRepository } from './me.repository.js';
import type { UpdateProfileInput } from './me.schema.js';
import type { MeProfile } from './me.types.js';

/**
 * `/me` business logic. Assembles the caller's profile and memberships.
 * Factory function (functions + DI, no classes).
 */
export const createMeService = (deps: { repo: MeRepository }) => {
  const { repo } = deps;

  /** TOTP MFA on/off from Cognito. Best-effort: the profile shouldn't fail because the MFA
   *  lookup hiccuped, so an error logs and reports `false`. */
  const mfaEnabled = async (userId: string, accessToken: string): Promise<boolean> => {
    try {
      return await cognitoGetMfaEnabled(accessToken);
    } catch (err) {
      logger.warn({ err, userId }, 'cognito mfa status fetch failed');
      return false;
    }
  };

  /**
   * The identity is portal-agnostic (one human, one login) but the memberships
   * are not — `portalType` comes from the route's bound portal, so each front
   * door answers only for the face it belongs to.
   */
  const getProfile = async (
    userId: string,
    portalType: PortalType,
    accessToken: string,
  ): Promise<MeProfile> => {
    const user = await repo.findUserById(userId);
    // The token verified but the row is gone — treat as not found.
    if (!user) throw createError(404, 'User not found');

    const [memberships, mfa] = await Promise.all([
      repo.findMemberships(userId, portalType),
      mfaEnabled(userId, accessToken),
    ]);
    return toMeProfile(user, memberships, mfa);
  };

  /**
   * The same profile, for the admin portal — which binds no face, so it cannot go through
   * `getProfile`. `memberships` here is the orgs the caller may administer: their own orgs with
   * `admin_portal_enabled` on. An empty list means the session is valid and opens nothing here.
   */
  const getAdminProfile = async (
    userId: string,
    accessToken: string,
  ): Promise<MeProfile> => {
    const user = await repo.findUserById(userId);
    if (!user) throw createError(404, 'User not found');

    const [memberships, mfa] = await Promise.all([
      repo.findAdminOrgs(userId),
      mfaEnabled(userId, accessToken),
    ]);
    return toMeProfile(user, memberships, mfa);
  };

  /** Update the caller's profile, then return the fresh profile (same shape as getProfile). */
  const updateProfile = async (
    userId: string,
    portalType: PortalType,
    accessToken: string,
    input: UpdateProfileInput,
  ): Promise<MeProfile> => {
    const user = await repo.updateProfile(userId, input);
    if (!user) throw createError(404, 'User not found');

    // Keep Cognito's name attributes in step. Best-effort: our DB is the source of truth the
    // app reads, so a Cognito hiccup shouldn't fail a change we've already persisted. On failure
    // the token keeps the OLD name (a refresh mints tokens from Cognito's current attributes, not
    // our DB, so it won't re-sync) until the next successful update — cosmetic, since the name is
    // read from our DB, not the token.
    if (user.cognitoSub) {
      try {
        await cognitoUpdateName(user.cognitoSub, input.fullName);
      } catch (err) {
        logger.warn({ err, userId }, 'cognito name sync failed after profile update');
      }
    }

    const [memberships, mfa] = await Promise.all([
      repo.findMemberships(userId, portalType),
      mfaEnabled(userId, accessToken),
    ]);
    return toMeProfile(user, memberships, mfa);
  };

  return { getAdminProfile, getProfile, updateProfile };
};

export type MeService = ReturnType<typeof createMeService>;
