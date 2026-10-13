import createError from 'http-errors';
import {
  deriveSourcingTimeline,
  deriveVendorSourcingTimeline,
} from './sourcing.timeline.js';
import type { SourcingTimelineRepository } from './sourcing.timeline.repository.js';
import type { SourcingTimeline, VendorSourcingTimeline } from './sourcing.types.js';

/**
 * The component-sourcing timeline: read the facts, derive the stages. Read-only, and a service
 * of its own rather than a method on the sourcing service, because it depends on none of that
 * service's collaborators.
 */
export const createSourcingTimelineService = (deps: {
  repo: SourcingTimelineRepository;
}) => {
  const { repo } = deps;

  const getTimeline = async (
    orgId: string,
    projectId: string,
  ): Promise<SourcingTimeline> => {
    const facts = await repo.loadFacts(orgId, projectId);
    if (!facts) throw createError(404, 'Project not found');
    return deriveSourcingTimeline(projectId, facts);
  };

  /**
   * A vendor's own journey on a project shared with it. `customerOrgId` comes from the RFQ gate
   * the caller already ran: the project's records live in the customer's org, and only the
   * vendor's own slice of them is returned.
   */
  const getVendorTimeline = async (
    customerOrgId: string,
    projectId: string,
    vendorOrgId: string,
  ): Promise<VendorSourcingTimeline> => {
    const facts = await repo.loadFacts(customerOrgId, projectId);
    if (!facts) throw createError(404, 'Project not found');
    return deriveVendorSourcingTimeline(projectId, vendorOrgId, facts);
  };

  return { getTimeline, getVendorTimeline };
};

export type SourcingTimelineService = ReturnType<typeof createSourcingTimelineService>;
