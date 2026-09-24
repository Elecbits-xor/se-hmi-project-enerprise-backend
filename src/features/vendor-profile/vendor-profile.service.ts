import createError from 'http-errors';
import { presignGetUrl } from '../../shared/s3.js';
import {
  collectOwnFileKeys,
  toVendorProfile,
  toVendorReviewItem,
} from './vendor-profile.dto.js';
import type {
  VendorProfileRepository,
  VendorReviewDecision,
} from './vendor-profile.repository.js';
import type {
  CreateVendorProfileInput,
  ListVendorProfilesQuery,
  PlatformVendorProfileResponse,
  UpdateVendorProfileInput,
  VendorProfileResponse,
  VendorReviewList,
} from './vendor-profile.schema.js';

/**
 * Vendor profile business logic. The profile is always scoped to the caller's org (one profile
 * per org), so a caller can only ever create/read their own, and every route is owner-gated
 * before reaching here. Dependencies injected (the controller binds the repo to the request
 * db), so the service stays pure orchestration.
 */
export const createVendorProfileService = (deps: { repo: VendorProfileRepository }) => {
  const { repo } = deps;

  /**
   * Create the org's vendor profile + its service offerings. One profile per org: 409 if one
   * already exists (checked up front for a clean error, and again via the unique index in case
   * two creates race). `orgId`/`membershipId` come from the caller's membership, never the body.
   */
  const create = async (
    orgId: string,
    membershipId: string,
    input: CreateVendorProfileInput,
  ): Promise<VendorProfileResponse> => {
    if (await repo.findByOrg(orgId)) {
      throw createError(409, 'A vendor profile already exists for this organization', {
        code: 'VENDOR_PROFILE_EXISTS',
      });
    }
    try {
      const { profile, orgName, offerings } = await repo.createWithOfferings({
        orgId,
        membershipId,
        common: input.common,
        services: input.services,
      });
      return toVendorProfile({ profile, orgName, offerings });
    } catch (err) {
      // Lost a create race: the other request inserted first (org_id unique).
      if ((err as { code?: string }).code === '23505') {
        throw createError(409, 'A vendor profile already exists for this organization', {
          code: 'VENDOR_PROFILE_EXISTS',
        });
      }
      throw err;
    }
  };

  /** The org's vendor profile with its active offerings. 404 if not created yet. */
  const get = async (orgId: string): Promise<VendorProfileResponse> => {
    const found = await repo.findByOrg(orgId);
    if (!found) {
      throw createError(404, 'Vendor profile not found', {
        code: 'VENDOR_PROFILE_NOT_FOUND',
      });
    }
    const offerings = await repo.listActiveOfferings(found.profile.id);
    return toVendorProfile({ ...found, offerings });
  };

  /**
   * Update the org's profile (replace-per-section common; sync offerings if `services` sent).
   * Scoped by the caller's org, so a caller only ever edits their own. 404 if not created yet
   * (create is a separate step). Every save sends the profile back for review (`submitted`,
   * unverified) — only the platform moves it on from there.
   */
  const update = async (
    orgId: string,
    input: UpdateVendorProfileInput,
  ): Promise<VendorProfileResponse> => {
    const result = await repo.updateByOrg({
      orgId,
      common: input.common,
      services: input.services,
    });
    if ('notFound' in result) {
      throw createError(404, 'Vendor profile not found', {
        code: 'VENDOR_PROFILE_NOT_FOUND',
      });
    }
    return toVendorProfile({
      profile: result.profile,
      orgName: result.orgName,
      offerings: result.offerings,
    });
  };

  // --- Platform review ------------------------------------------------------------------

  /** The review queue page with the per-stage counts its filter tabs show. */
  const listForReview = async (
    query: ListVendorProfilesQuery,
  ): Promise<VendorReviewList> => {
    const { rows, total, counts } = await repo.listForReview(query);
    return {
      vendors: rows.map(toVendorReviewItem),
      counts: {
        all: counts.not_submitted + counts.submitted + counts.verified + counts.rejected,
        ...counts,
      },
      pagination: { total, limit: query.limit, offset: query.offset },
    };
  };

  /**
   * Verify or reject the org's submitted profile. Only a `submitted` profile can be decided: a
   * decision on anything else is a 409, which is also what the losing side of two reviewers
   * deciding at once gets.
   */
  const decide = async (
    orgId: string,
    decision: VendorReviewDecision,
  ): Promise<VendorProfileResponse> => {
    const result = await repo.decide({ orgId, decision });
    if ('notFound' in result) {
      throw createError(404, 'Vendor profile not found', {
        code: 'VENDOR_PROFILE_NOT_FOUND',
      });
    }
    if ('notPending' in result) {
      throw createError(
        409,
        `Only a submitted profile can be reviewed; this one is ${result.notPending}`,
        { code: 'VENDOR_PROFILE_NOT_PENDING' },
      );
    }
    return toVendorProfile(result);
  };

  /** The org's profile for a platform reviewer, with a download URL for each file it names. */
  const getForPlatform = async (
    orgId: string,
  ): Promise<PlatformVendorProfileResponse> => {
    const profile = await get(orgId);
    const keys = collectOwnFileKeys(profile);
    const urls = await Promise.all(keys.map((key) => presignGetUrl(key)));
    return {
      ...profile,
      fileUrls: Object.fromEntries(keys.map((key, i) => [key, urls[i]])),
    };
  };

  return { create, get, update, listForReview, getForPlatform, decide };
};

export type VendorProfileService = ReturnType<typeof createVendorProfileService>;
