import { toOrganizationSummary } from './organizations.dto.js';
import type { OrganizationsRepository } from './organizations.repository.js';
import type { ListOrganizationsQuery, OrganizationList } from './organizations.schema.js';

/**
 * Platform organization administration. God-mode read: list every organization on the
 * platform, paged. No org scoping — this is the audited cross-tenant path; the route gates
 * access to platform members. Dependencies injected (the controller binds the repo to the
 * request-scoped db), so the service stays pure orchestration.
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

  return { listOrganizations };
};

export type OrganizationsService = ReturnType<typeof createOrganizationsService>;
