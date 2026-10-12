import type { OrganizationRow } from './organizations.repository.js';
import type { OrgProfile, OrganizationSummary } from './organizations.schema.js';

/**
 * Pure row -> response mappers for the organizations feature. The return type is the
 * `z.infer<>` DTO, so a schema change fails to compile here until the mapper is updated —
 * the response can't silently drift from what's documented.
 */

/** An organization row as the platform admin list returns it. */
export const toOrganizationSummary = (o: OrganizationRow): OrganizationSummary => ({
  id: o.id,
  name: o.name,
  slug: o.slug,
  adminPortalEnabled: o.adminPortalEnabled,
  createdAt: o.createdAt.toISOString(),
  updatedAt: o.updatedAt.toISOString(),
});

/** A full org row as the caller's own-org profile response. */
export const toOrgProfile = (o: OrganizationRow): OrgProfile => ({
  id: o.id,
  name: o.name,
  slug: o.slug,
  legalEntity: o.legalEntity,
  industry: o.industry,
  website: o.website,
  description: o.description,
  annualTurnover: o.annualTurnover,
  createdAt: o.createdAt.toISOString(),
  updatedAt: o.updatedAt.toISOString(),
});
