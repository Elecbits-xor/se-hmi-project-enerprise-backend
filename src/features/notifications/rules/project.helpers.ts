import type {
  Counterparty,
  ContextReader,
  NotificationTarget,
  ProjectContext,
} from '../notifications.types.js';
import { orgCounterparty } from './counterparty.js';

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
export const customerCounterparty = (ctx: ProjectContext): Counterparty[] =>
  orgCounterparty(ctx.customerOrg.id, 'customer');

/** One vendor org, on its vendor face. */
export const vendorCounterparty = (vendorOrgId: string): Counterparty[] =>
  orgCounterparty(vendorOrgId, 'vendor');

/** Each vendor whose quote the customer accepted — each hears about its own. */
export const acceptedVendorCounterparties = (ctx: ProjectContext): Counterparty[] =>
  ctx.acceptedVendorOrgs.flatMap((vendor) => vendorCounterparty(vendor.id));
