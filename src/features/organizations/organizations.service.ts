import createError from 'http-errors';
import { toOrganizationSummary, toOrgProfile } from './organizations.dto.js';
import type { OrganizationsRepository } from './organizations.repository.js';
import type {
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

  return { listOrganizations, getOrgProfile, updateOrgProfile };
};

export type OrganizationsService = ReturnType<typeof createOrganizationsService>;
