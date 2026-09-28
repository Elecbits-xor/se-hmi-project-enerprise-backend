import createError from 'http-errors';
import type { PoPiRepository } from '../po-pi/po-pi.repository.js';
import { toProject } from './component-sourcing.dto.js';
import type { QuoteRepository } from './component-sourcing.quote.repository.js';
import type { ComponentSourcingRepository } from './component-sourcing.repository.js';
import type {
  CreateProjectInput,
  SetSelectionsInput,
} from './component-sourcing.schema.js';
import type {
  Project,
  SelectionsResult,
  VendorTotals,
} from './component-sourcing.types.js';

/**
 * Component-sourcing business logic. Factory function + DI (no classes). Row ->
 * response mapping lives in the DTO module; this file is only rules + orchestration.
 */
export const createComponentSourcingService = (deps: {
  repo: ComponentSourcingRepository;
  quotes: QuoteRepository;
  poPi: Pick<PoPiRepository, 'findActiveVendorOrgIds'>;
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
   * there is none, rather than creating one (docs/23 §7).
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

    // Once a vendor's PO is live their basket is committed, so no line may move into or out of
    // it. Scoped to that VENDOR, not the project: a PO with vendor A must not freeze the
    // customer's ability to source the rest of the BOM from vendor B (docs/23 §10).
    //
    // Locked lines are reported in `skipped`, not thrown — 95 lines applying while 5 report is a
    // better answer than refusing all 100.
    const lockedVendorOrgIds = await poPi.findActiveVendorOrgIds(projectId);

    // Lines that could not be applied are REPORTED, not thrown: rejecting a 100-line accept
    // because one vendor withdrew one line mid-flight would make the grid unusable.
    return quotes.applyAcceptances({
      orgId,
      projectId,
      selections: input.selections,
      lockedVendorOrgIds,
    });
  };

  /**
   * What each vendor's accepted lines come to. Read before raising POs: a project sourced from
   * three vendors needs three POs, and this is what each will carry.
   *
   * Rows arrive per (vendor, currency); they are folded into one entry per vendor here so the
   * response has one row per PO the customer will raise.
   */
  const getVendorTotals = async (
    orgId: string,
    projectId: string,
  ): Promise<VendorTotals> => {
    if (!(await repo.findById(orgId, projectId))) {
      throw createError(404, 'Project not found');
    }
    const rows = await quotes.listAcceptedVendorTotals(orgId, projectId);

    const byVendor = new Map<string, VendorTotals['vendors'][number]>();
    for (const row of rows) {
      const entry = byVendor.get(row.vendorOrgId) ?? {
        vendorOrg: { id: row.vendorOrgId, name: row.vendorName },
        lineCount: 0,
        totals: [],
      };
      entry.lineCount += row.lineCount;
      entry.totals.push({
        currency: row.currency,
        subtotal: row.subtotal,
        taxAmount: row.taxAmount,
        total: row.total,
      });
      byVendor.set(row.vendorOrgId, entry);
    }
    return { projectId, vendors: [...byVendor.values()] };
  };

  return { createProject, getProject, setSelections, getVendorTotals };
};

export type ComponentSourcingService = ReturnType<typeof createComponentSourcingService>;
