import type { PermissionKey } from '../../../shared/constants/permissions.js';
import type {
  ContextReader,
  NotificationTarget,
  ProjectContext,
  RecipientSpec,
} from '../notifications.types.js';

/**
 * The pieces the sourcing, assembly and fab rules share — pure, so each module still states its
 * own rules (and can diverge) while the context load, link targets and wording are written once.
 */

export const projectTarget = (projectId: string): NotificationTarget => ({
  kind: 'project',
  id: projectId,
  projectId,
});

export const quotesTarget = (projectId: string): NotificationTarget => ({
  kind: 'project_quotes',
  id: projectId,
  projectId,
});

export const loadProjectContext = (
  payload: { projectId: string; vendorOrgId?: string; selectionIds?: string[] },
  reader: ContextReader,
) =>
  reader.findProjectContext({
    projectId: payload.projectId,
    vendorOrgId: payload.vendorOrgId ?? null,
    selectionIds: payload.selectionIds ?? [],
  });

export const vendorName = (ctx: ProjectContext): string =>
  ctx.vendorOrg?.name ?? 'A vendor';

export const lines = (count: number): string => `${count} line${count === 1 ? '' : 's'}`;

/** Holders of `key` on the customer's own face. */
export const customerHolders = (
  ctx: ProjectContext,
  key: PermissionKey,
): RecipientSpec[] => [
  { kind: 'permission', orgId: ctx.customerOrg.id, portalType: 'customer', key },
];

/** Holders of `key` on the vendor face of one vendor org. */
export const vendorHolders = (
  vendorOrgId: string,
  key: PermissionKey,
): RecipientSpec[] => [
  { kind: 'permission', orgId: vendorOrgId, portalType: 'vendor', key },
];

/** Holders of `key` at each vendor whose quote the customer accepted — each hears about its own. */
export const acceptedVendorHolders = (
  ctx: ProjectContext,
  key: PermissionKey,
): RecipientSpec[] =>
  ctx.acceptedVendorOrgs.flatMap((vendor) => vendorHolders(vendor.id, key));
