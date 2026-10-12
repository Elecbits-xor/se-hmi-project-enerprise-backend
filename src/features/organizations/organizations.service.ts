import createError from 'http-errors';
import type { PortalType } from '../../shared/constants/constants.js';
import { slugify } from '../../shared/helpers/helpers.js';
import { toOrganizationSummary, toOrgProfile } from './organizations.dto.js';
import type { OrganizationsRepository } from './organizations.repository.js';
import type {
  AdminPortalStatus,
  CreateOrgInput,
  EnabledFace,
  ListOrganizationsQuery,
  OrganizationList,
  OrgProfile,
  UpdateOrgProfileInput,
} from './organizations.schema.js';

/**
 * Organization service. Two responsibilities: the platform god-mode list (cross-tenant,
 * gated to platform members by the route) and a customer's own-org profile read/update
 * (scoped by the caller's `orgId`). Dependencies injected (the controller binds the repo to
 * the request-scoped db), so the service stays pure orchestration.
 */
export const createOrganizationsService = (deps: { repo: OrganizationsRepository }) => {
  const { repo } = deps;

  /** A page of every organization on the platform, newest first by default. */
  const listOrganizations = async (
    query: ListOrganizationsQuery,
  ): Promise<OrganizationList> => {
    const { search, sort, limit, offset } = query;
    const { rows, total } = await repo.list({ search, sort, limit, offset });
    return {
      organizations: rows.map(toOrganizationSummary),
      pagination: { total, limit, offset },
    };
  };

  /**
   * Every organization on the platform, for a caller who administers at least one admin-enabled
   * org — the admin console's org picker. The same page as the platform list; the check is what
   * keeps an ordinary customer or vendor account from reading it.
   */
  const listOrganizationsForAdmin = async (
    userId: string,
    query: ListOrganizationsQuery,
  ): Promise<OrganizationList> => {
    if (!(await repo.administersAnyOrg(userId))) {
      throw createError(403, 'This account has no admin access');
    }
    return listOrganizations(query);
  };

  /**
   * Switch an org's admin console on or off (platform staff only — the route enforces it).
   *
   * On requires both faces: the console is one door over an org's customer AND vendor sides, and
   * its gates resolve a member of either. An org with only one face would get a console with
   * nothing to unify, so it is refused rather than half-enabled. Off is unconditional.
   */
  const setAdminPortal = async (
    orgId: string,
    enabled: boolean,
  ): Promise<AdminPortalStatus> => {
    if (enabled) {
      const faces = await repo.findFaces(orgId);
      if (!faces.customer || !faces.vendor) {
        throw createError(
          422,
          'The admin portal needs the organization to have both a customer and a vendor membership',
          { code: 'ADMIN_PORTAL_REQUIRES_BOTH_FACES', details: faces },
        );
      }
    }
    const row = await repo.setAdminPortalEnabled(orgId, enabled);
    if (!row) throw createError(404, 'Organization not found');
    return { orgId: row.id, adminPortalEnabled: row.adminPortalEnabled };
  };

  /** The caller's own-org profile. `orgId` comes from their membership, so it always exists;
   *  the 404 is only a guard against a row deleted mid-request. */
  const getOrgProfile = async (orgId: string): Promise<OrgProfile> => {
    const row = await repo.findProfile(orgId);
    if (!row) throw createError(404, 'Organization not found');
    return toOrgProfile(row);
  };

  /** Update the caller's own-org profile, then return the fresh profile. */
  const updateOrgProfile = async (
    orgId: string,
    patch: UpdateOrgProfileInput,
  ): Promise<OrgProfile> => {
    const row = await repo.updateProfile(orgId, patch);
    if (!row) throw createError(404, 'Organization not found');
    return toOrgProfile(row);
  };

  /**
   * Create a new org for the authenticated caller, making them its owner on the portal they
   * called through. Derives the slug the same way signup does; a blank slug (name has no
   * letters/digits) is a 400, a taken slug a 409 (from the repo).
   */
  const createOrg = async (
    userId: string,
    portalType: PortalType,
    input: CreateOrgInput,
  ): Promise<OrgProfile> => {
    const slug = slugify(input.name);
    if (!slug) {
      throw createError(400, 'Organization name must contain letters or numbers', {
        code: 'INVALID_ORG_NAME',
      });
    }
    const org = await repo.createOrg({ userId, name: input.name, slug, portalType });
    return toOrgProfile(org);
  };

  /**
   * Enable a second face (`targetPortal`) on an org the caller already owns, making them its
   * owner on that face. The route has already proven the caller owns the *current* face; 409
   * if the target face is already enabled for them.
   */
  const enableFace = async (
    userId: string,
    orgId: string,
    targetPortal: PortalType,
  ): Promise<EnabledFace> => {
    const outcome = await repo.enableFace(userId, orgId, targetPortal);
    if ('reason' in outcome) {
      throw createError(409, `The ${targetPortal} face is already enabled on this org`, {
        code: 'FACE_ALREADY_ENABLED',
      });
    }
    return { orgId, ...outcome.membership };
  };

  return {
    listOrganizations,
    listOrganizationsForAdmin,
    setAdminPortal,
    getOrgProfile,
    updateOrgProfile,
    createOrg,
    enableFace,
  };
};

export type OrganizationsService = ReturnType<typeof createOrganizationsService>;
