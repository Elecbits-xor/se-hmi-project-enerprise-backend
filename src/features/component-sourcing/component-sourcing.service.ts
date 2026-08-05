import createError from 'http-errors';
import { toProject } from './component-sourcing.dto.js';
import type { QuoteRepository } from './component-sourcing.quote.repository.js';
import type { ComponentSourcingRepository } from './component-sourcing.repository.js';
import type { CreateProjectInput } from './component-sourcing.schema.js';
import type { Project, SelectedOffer } from './component-sourcing.types.js';

/**
 * Component-sourcing business logic. Factory function + DI (no classes). Row ->
 * response mapping lives in the DTO module; this file is only rules + orchestration.
 */
export const createComponentSourcingService = (deps: {
  repo: ComponentSourcingRepository;
  quotes: QuoteRepository;
}) => {
  const { repo, quotes } = deps;

  /** Create a project for the caller's org and link it to the given BOMs. */
  const createProject = async (
    input: CreateProjectInput,
    ctx: { orgId: string; membershipId: string },
  ): Promise<Project> => {
    const { bomFileIds, ...project } = input;
    const row = await repo.createWithBoms(
      {
        orgId: ctx.orgId,
        createdByMembershipId: ctx.membershipId,
        name: project.name,
        boardsCount: project.boardsCount,
        description: project.description,
        preferredPaymentTerms: project.preferredPaymentTerms,
        certification: project.certification,
        production: project.production,
        alternate: project.alternate,
      },
      bomFileIds,
    );
    // The linked BOMs are exactly the (deduped) ids we just attached — createWithBoms
    // rolls back unless every one was claimed, so no need to re-query them here.
    return toProject(row, [...new Set(bomFileIds)]);
  };

  /** Fetch a single project the caller's org owns, with its attached BOM file ids. */
  const getProject = async (orgId: string, id: string): Promise<Project> => {
    const row = await repo.findById(orgId, id);
    if (!row) throw createError(404, 'Project not found');
    const bomFileIds = await repo.findBomFileIds(orgId, id);
    return toProject(row, bomFileIds);
  };

  /**
   * Select (or clear, with `offerId: null`) the manually-chosen offer for a BOM
   * line. Best-price / best-lead-time are derived on the client, so the only thing
   * persisted here is a human pick. Guard: only a PRICED offer (reason null) can be
   * chosen — selecting an out-of-stock / not-found / errored one is rejected with
   * that exact reason so the UI can explain why the cell isn't selectable.
   */
  const selectOffer = async (
    orgId: string,
    bomLineItemId: string,
    offerId: string | null,
  ): Promise<SelectedOffer> => {
    if (offerId) {
      const offer = await quotes.findOfferForLine(orgId, bomLineItemId, offerId);
      if (!offer) throw createError(404, 'Offer not found for this line');
      if (offer.reason) {
        // Only the `message` and `code` reach the client (see errorHandler), so the
        // exact reason rides in the message — the UI shows why the cell can't be picked.
        throw createError(409, `Offer is not selectable: ${offer.reason}`, {
          code: 'OFFER_NOT_SELECTABLE',
        });
      }
    }

    const updated = await quotes.setSelectedOffer(orgId, bomLineItemId, offerId);
    if (!updated) throw createError(404, 'Quote line not found');
    return { lineId: updated.bomLineItemId, selectedOfferId: updated.selectedOfferId };
  };

  return { createProject, getProject, selectOffer };
};

export type ComponentSourcingService = ReturnType<typeof createComponentSourcingService>;
