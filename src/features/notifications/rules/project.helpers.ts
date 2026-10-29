import type {
  Audience,
  ContextReader,
  NotificationTarget,
  ProjectContext,
} from '../notifications.types.js';
import { orgAudience } from './audience.js';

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

/** The project's customer, on its customer face. */
export const customerAudience = (ctx: ProjectContext): Audience[] =>
  orgAudience(ctx.customerOrg.id, 'customer');

/** One vendor org, on its vendor face. */
export const vendorAudience = (vendorOrgId: string): Audience[] =>
  orgAudience(vendorOrgId, 'vendor');

/** Each vendor whose quote the customer accepted — each hears about its own. */
export const acceptedVendorsAudience = (ctx: ProjectContext): Audience[] =>
  ctx.acceptedVendorOrgs.flatMap((vendor) => vendorAudience(vendor.id));
