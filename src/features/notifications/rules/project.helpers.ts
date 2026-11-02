import type {
  Counterparty,
  ContextReader,
  NotificationTarget,
  Participants,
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

/** The customer's participant: whoever created the project. */
export const customerParticipants = (ctx: ProjectContext): Participants => ({
  counterparty: ctx.creatorMembershipId ? [ctx.creatorMembershipId] : [],
});

/** Each accepted vendor's participants: who forwarded the accepted quote and who priced it. */
export const acceptedVendorParticipants = (ctx: ProjectContext): Participants => ({
  counterparty: ctx.acceptedParticipantIds,
});

/** A draft's participants: everyone in the drafting vendor who has priced this project. */
export const draftParticipants = (ctx: ProjectContext): Participants => ({
  myOrg: ctx.vendorQuoterIds,
});
