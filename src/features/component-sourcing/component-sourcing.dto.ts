import type { ProjectRow } from './component-sourcing.repository.js';
import type { Project } from './component-sourcing.types.js';

/**
 * Row -> response DTO mappers for component sourcing. Pure functions, no I/O — the
 * one place a cs_projects row becomes the API `Project` shape, so services stay
 * about rules and serialization can't drift (the return type is the Zod-inferred
 * DTO, so a schema change breaks compilation here until the mapper is updated).
 *
 * The jsonb columns come back as `unknown` from the driver; they were validated by
 * Zod on write, so we assert them back to the documented shape.
 */
export const toProject = (row: ProjectRow): Project => ({
  id: row.id,
  orgId: row.orgId,
  createdByMembershipId: row.createdByMembershipId,
  name: row.name,
  boardsCount: row.boardsCount,
  description: row.description,
  preferredPaymentTerms: row.preferredPaymentTerms as Project['preferredPaymentTerms'],
  certification: row.certification as Project['certification'],
  production: row.production as Project['production'],
  alternate: row.alternate as Project['alternate'],
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});
