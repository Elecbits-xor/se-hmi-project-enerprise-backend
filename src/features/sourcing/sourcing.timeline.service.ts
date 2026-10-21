import createError from 'http-errors';
import {
  deriveSourcingTimeline,
  deriveVendorSourcingTimeline,
} from './sourcing.timeline.js';
import type { TimelineProjectType } from '../../shared/constants/constants.js';
import type { SourcingTimelineRepository } from './sourcing.timeline.repository.js';
import type { SourcingTimeline, VendorSourcingTimeline } from './sourcing.types.js';

/**
 * The project timeline: read the facts, derive the stages. Read-only, and a service of its own
 * rather than a method on the sourcing service, because it depends on none of that service's
 * collaborators.
 *
 * Fab and assembly projects use it too, by `kind`: their journey from RFQ to inspection is the
 * component-sourcing one with a single seller, so the stage rules are shared rather than copied.
 */
export const createSourcingTimelineService = (deps: {
  repo: SourcingTimelineRepository;
}) => {
  const { repo } = deps;

  const getTimeline = async (
    orgId: string,
    projectId: string,
    kind: TimelineProjectType = 'component_sourcing',
  ): Promise<SourcingTimeline> => {
    const facts = await repo.loadFacts(orgId, projectId, kind);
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
    kind: TimelineProjectType = 'component_sourcing',
  ): Promise<VendorSourcingTimeline> => {
    const facts = await repo.loadFacts(customerOrgId, projectId, kind);
    if (!facts) throw createError(404, 'Project not found');
    return deriveVendorSourcingTimeline(projectId, vendorOrgId, facts);
  };

  return { getTimeline, getVendorTimeline };
};

export type SourcingTimelineService = ReturnType<typeof createSourcingTimelineService>;
