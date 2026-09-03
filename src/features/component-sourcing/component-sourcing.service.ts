import createError from 'http-errors';
import type { PoPiRepository } from '../po-pi/po-pi.repository.js';
import { toProject } from './component-sourcing.dto.js';
import type { QuoteRepository } from './component-sourcing.quote.repository.js';
import type { ComponentSourcingRepository } from './component-sourcing.repository.js';
import type {
  CreateProjectInput,
  SetSelectionsInput,
} from './component-sourcing.schema.js';
import type { Project, SelectionsResult } from './component-sourcing.types.js';

/**
 * Component-sourcing business logic. Factory function + DI (no classes). Row ->
 * response mapping lives in the DTO module; this file is only rules + orchestration.
 */
export const createComponentSourcingService = (deps: {
  repo: ComponentSourcingRepository;
  quotes: QuoteRepository;
  poPi: Pick<PoPiRepository, 'findActiveByProject'>;
}) => {
  const { repo, quotes, poPi } = deps;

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
   * Accept (or clear) vendors' forwarded quotes across a project's BOM lines.
   *
   * This is a commercial act, not a display preference: it is what a PO is raised against and what
   * checkout charges. So it can only ever name a quote a vendor actually FORWARDED — the
   * repository resolves each offer to an existing `bom_quote_org_selections` row and refuses if
   * there is none, rather than creating one (docs/20 §6.3).
   *
   * Every line applies in one transaction. A partly-applied accept can leave a project sourced
   * from two vendors, and v1 has one PO, one order and one checkout per project — there is no
   * state to represent the half-way point.
   */
  const setSelections = async (
    orgId: string,
    projectId: string,
    input: SetSelectionsInput,
  ): Promise<SelectionsResult> => {
    // A cross-org project id is a 404, not a 403 — the caller learns nothing about it.
    if (!(await repo.findById(orgId, projectId))) {
      throw createError(404, 'Project not found');
    }

    // Once a PO is live the accepted quote is committed — changing it would invalidate a document
    // the vendor has already acted on.
    //
    // Project-wide, not per line. docs/20 §4.6 puts the lock on the LINE, which is right once a
    // project can source from several vendors: a PO with vendor A must not freeze sourcing from
    // vendor B. In v1 one accepted vendor means one agreement covering every line, so the two are
    // equivalent — deferred deliberately, not overlooked.
    if (await poPi.findActiveByProject(projectId)) {
      throw createError(
        409,
        'A purchase order is active for this project; its quotes are locked',
        { code: 'PROJECT_LOCKED' },
      );
    }

    // Lines that could not be applied are REPORTED, not thrown: rejecting a 100-line accept
    // because one vendor withdrew one line mid-flight would make the grid unusable.
    return quotes.applyAcceptances({ orgId, projectId, selections: input.selections });
  };

  return { createProject, getProject, setSelections };
};

export type ComponentSourcingService = ReturnType<typeof createComponentSourcingService>;
