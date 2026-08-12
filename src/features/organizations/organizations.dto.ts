import type { OrganizationRow } from './organizations.repository.js';
import type { OrganizationSummary } from './organizations.schema.js';

/**
 * Pure row -> response mappers for platform org administration. The return type is the
 * `z.infer<>` DTO, so a schema change fails to compile here until the mapper is updated —
 * the response can't silently drift from what's documented.
 */

/** An organization row as the platform admin list returns it. */
export const toOrganizationSummary = (o: OrganizationRow): OrganizationSummary => ({
  id: o.id,
  name: o.name,
  slug: o.slug,
  createdAt: o.createdAt.toISOString(),
  updatedAt: o.updatedAt.toISOString(),
});
