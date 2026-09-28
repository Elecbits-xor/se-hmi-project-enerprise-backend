import createError from 'http-errors';
import type { RfqService } from '../rfq/rfq.service.js';
import { normalizeMpn } from '../../shared/helpers/helpers.js';
import {
  assemblyRequirementsFrom,
  toDemandLine,
  toDemandOverview,
  toProjectDemand,
  withMatches,
  withStock,
} from './stock.demand.dto.js';
import type { DemandLineRow, StockDemandRepository } from './stock.demand.repository.js';
import type {
  DemandOverview,
  DemandOverviewQuery,
  ProjectDemand,
} from './stock.demand.schema.js';
import type { StockRepository } from './stock.repository.js';

/**
 * Stock demand: what the projects shared with a vendor need, held against that vendor's stock.
 *
 * Two repositories, on purpose: the demand side reads projects and their requirements, and the
 * stock side is read only through the stock repository, which stays the one place stock tables
 * are touched. Gated by the RFQ share, which is type-agnostic: a vendor never shared a project
 * cannot tell it apart from one that does not exist.
 */
export const createStockDemandService = (deps: {
  demandRepo: StockDemandRepository;
  stockRepo: Pick<StockRepository, 'sumShippableByMaterial'>;
  rfq: Pick<RfqService, 'resolveInvitedVendor'>;
}) => {
  const { demandRepo, stockRepo, rfq } = deps;

  /**
   * Every requirement line of the given projects, from whichever source each type has.
   *
   * Sourcing lines are table rows, matched to the vendor's items in the same query. Assembly
   * lines come out of a parsed BOM file, so they are read, turned into lines here, and matched
   * in one further query for all their MPNs at once. The two are then one list: nothing after
   * this point cares where a line came from.
   */
  const requirementLines = async (
    vendorOrgId: string,
    projectIds: string[],
  ): Promise<DemandLineRow[]> => {
    const [sourcing, assemblyBoms] = await Promise.all([
      demandRepo.listSourcingLines(projectIds, vendorOrgId),
      demandRepo.listAssemblyBoms(projectIds, vendorOrgId),
    ]);
    const assembly = assemblyBoms.flatMap(assemblyRequirementsFrom);
    const matches = await demandRepo.matchComponentsByMpn(vendorOrgId, [
      ...new Set(assembly.map((line) => normalizeMpn(line.mpn))),
    ]);
    return [...sourcing, ...withMatches(assembly, matches)];
  };

  /** The stock of every item the lines matched, read in one query. */
  const attachStock = async (vendorOrgId: string, lines: DemandLineRow[]) => {
    const materialIds = [
      ...new Set(lines.flatMap((line) => (line.materialId ? [line.materialId] : []))),
    ];
    return withStock(
      lines,
      await stockRepo.sumShippableByMaterial(vendorOrgId, materialIds),
    );
  };

  /** The shared, supported project and its lines against stock: the base of both reads below. */
  const loadProjectDemand = async (ctx: { vendorOrgId: string; projectId: string }) => {
    await rfq.resolveInvitedVendor(ctx.projectId, ctx.vendorOrgId);
    const project = await demandRepo.findProject(ctx.projectId, ctx.vendorOrgId);
    if (!project) {
      // Shared, but its type has no requirement source yet: nothing to hold stock against.
      throw createError(
        404,
        'This project type has no material requirement to check yet',
        {
          code: 'STOCK_DEMAND_UNSUPPORTED_TYPE',
        },
      );
    }

    const lines = await requirementLines(ctx.vendorOrgId, [ctx.projectId]);
    const withQuantities = await attachStock(ctx.vendorOrgId, lines);
    return { project, lines: withQuantities.map(toDemandLine) };
  };

  /** One project, line by line. */
  const getProjectDemand = async (ctx: {
    vendorOrgId: string;
    projectId: string;
  }): Promise<ProjectDemand> => {
    const { project, lines } = await loadProjectDemand(ctx);
    return toProjectDemand(project, lines);
  };

  /**
   * What to buy for one project: the lines with a gap, biggest first, for the export.
   *
   * The same computation as the screen, so the file and the Stock check tab can never disagree
   * about a quantity. Lines covered only after IQC are included: they are short today, and
   * whether to wait for inspection is the buyer's call, which the file's IQC column informs.
   */
  const getToBuy = async (ctx: { vendorOrgId: string; projectId: string }) => {
    const { project, lines } = await loadProjectDemand(ctx);
    return {
      projectName: project.name,
      buildQuantity: project.buildQuantity,
      lines: lines
        .filter((line) => line.shortageQty > 0)
        .sort((a, b) => b.shortageQty - a.shortageQty || a.position - b.position),
    };
  };

  /**
   * Every shared project at once: each one's own coverage, and the buy list across all of them.
   *
   * No per-project gate call here: the project list IS the share list, read for this vendor's
   * org, so a project this vendor was never shared cannot appear in it to begin with.
   */
  const getOverview = async (ctx: {
    vendorOrgId: string;
    query: DemandOverviewQuery;
  }): Promise<DemandOverview> => {
    const projects = await demandRepo.listSharedProjects(
      ctx.vendorOrgId,
      ctx.query.status,
    );
    const lines = await requirementLines(
      ctx.vendorOrgId,
      projects.map((project) => project.projectId),
    );
    return toDemandOverview(
      projects,
      await attachStock(ctx.vendorOrgId, lines),
      ctx.query,
    );
  };

  return { getProjectDemand, getToBuy, getOverview };
};

export type StockDemandService = ReturnType<typeof createStockDemandService>;
