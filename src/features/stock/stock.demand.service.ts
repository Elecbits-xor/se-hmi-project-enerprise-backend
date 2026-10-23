import createError from 'http-errors';
import type { RfqService } from '../rfq/rfq.service.js';
import { normalizeMpn } from '../../shared/helpers/helpers.js';
import type { BomFileReader } from './stock.demand.bom-reader.js';
import {
  bomFileRequirementsFrom,
  boxBuildBomRefsFrom,
  toDemandLine,
  toDemandOverview,
  toProjectDemand,
  withMpnMatches,
  withReservations,
  withStock,
  type UnmatchedRequirement,
} from './stock.demand.dto.js';
import {
  stockOrgOf,
  type BoxBuildBomSetsRow,
  type DemandLineRow,
  type DemandScope,
  type StockDemandRepository,
} from './stock.demand.repository.js';
import type {
  DemandOverview,
  DemandOverviewQuery,
  ProjectDemand,
  UnreadBomFile,
} from './stock.demand.schema.js';
import type { StockRepository } from './stock.repository.js';
import type { StockReservationRepository } from './stock.reservation.repository.js';

/**
 * Stock demand: what a project needs, held against what is on the shelf. A vendor reads the
 * projects shared with it against its own stock.
 *
 * Two repositories, on purpose: the demand side reads projects and their requirements, and the
 * stock side is read only through the stock repository, which stays the one place stock tables
 * are touched. A shared read is gated by the RFQ share, which is type-agnostic: a vendor never
 * shared a project cannot tell it apart from one that does not exist.
 */
export const createStockDemandService = (deps: {
  demandRepo: StockDemandRepository;
  stockRepo: Pick<StockRepository, 'sumShippableByMaterial'>;
  reservationRepo: Pick<
    StockReservationRepository,
    | 'sumActiveByMaterial'
    | 'listActiveForProjects'
    | 'isLocked'
    | 'sumConsumedForProjects'
  >;
  rfq: Pick<RfqService, 'resolveInvitedVendor'>;
  readBomFile: BomFileReader;
}) => {
  const { demandRepo, stockRepo, reservationRepo, rfq, readBomFile } = deps;

  /**
   * A box build's BOM files as rows, read from storage: its BOMs are attachments, not parsed
   * uploads. A file the project names but its owner does not own is skipped (the ids come out of
   * a jsonb payload), and a file that cannot be read is reported rather than failing the check.
   */
  const readBoxBuildBoms = async (projects: BoxBuildBomSetsRow[]) => {
    const refsByProject = projects.map((project) => ({
      project,
      refs: boxBuildBomRefsFrom(project.bomSets),
    }));
    const documents = await demandRepo.findDocuments([
      ...new Set(refsByProject.flatMap(({ refs }) => refs.map((ref) => ref.documentId))),
    ]);
    const documentById = new Map(documents.map((document) => [document.id, document]));

    const perProject = await Promise.all(
      refsByProject.map(async ({ project, refs }) => {
        const files = refs.flatMap((ref) => {
          const document = documentById.get(ref.documentId);
          return document && document.orgId === project.orgId ? [{ ref, document }] : [];
        });
        const reads = await Promise.all(
          files.map(({ ref, document }) =>
            readBomFile({
              documentId: document.id,
              filename: document.filename,
              filekey: document.filekey,
              bomType: ref.bomType,
            }),
          ),
        );

        const lines: UnmatchedRequirement[] = [];
        const unread: UnreadBomFile[] = [];
        // Each file's rows number on from the previous file's, so a project's lines are one list.
        let nextPosition = 0;
        files.forEach(({ document }, index) => {
          const read = reads[index];
          if (!read) return;
          if (!read.ok) {
            unread.push({
              documentId: document.id,
              filename: document.filename,
              reason: read.reason,
            });
            return;
          }
          lines.push(
            ...bomFileRequirementsFrom(
              {
                projectId: project.projectId,
                bomFileId: document.id,
                rows: read.rows,
                buildQuantity: project.totalUnits,
              },
              nextPosition,
            ),
          );
          nextPosition += read.rows.length;
        });
        return { lines, unread };
      }),
    );

    return {
      lines: perProject.flatMap((project) => project.lines),
      unreadFiles: perProject.flatMap((project) => project.unread),
    };
  };

  /**
   * Every requirement line of the given projects, from whichever source each type has.
   *
   * Sourcing lines are table rows, matched to the stock org's items in the same query. Assembly
   * and box build lines come out of BOM files, so those are built here and matched by MPN in one
   * further query. Then they are one list: nothing after this point cares where a line came from.
   */
  const requirementLines = async (
    scope: DemandScope,
    projectIds: string[],
  ): Promise<{ lines: DemandLineRow[]; unreadFiles: UnreadBomFile[] }> => {
    const stockOrgId = stockOrgOf(scope);
    const [sourcing, assemblyBoms, boxBuilds] = await Promise.all([
      demandRepo.listSourcingLines(projectIds, scope),
      demandRepo.listAssemblyBoms(projectIds, scope),
      demandRepo.listBoxBuildBomSets(projectIds, scope),
    ]);
    const boxBuild = await readBoxBuildBoms(boxBuilds);

    const partLines = [
      ...assemblyBoms.flatMap((bom) => bomFileRequirementsFrom(bom)),
      ...boxBuild.lines,
    ];
    const mpnMatches = await demandRepo.matchComponentsByMpn(stockOrgId, [
      ...new Set(partLines.map((line) => normalizeMpn(line.mpn))),
    ]);

    return {
      lines: [...sourcing, ...withMpnMatches(partLines, mpnMatches)],
      unreadFiles: boxBuild.unreadFiles,
    };
  };

  /**
   * The stock of every item the lines matched, and who holds it: three queries whatever the
   * number of lines — the usable stock, the total each item has reserved, and the given
   * projects' own reservations.
   */
  const attachStock = async (
    stockOrgId: string,
    projectIds: string[],
    lines: DemandLineRow[],
  ) => {
    const materialIds = [
      ...new Set(lines.flatMap((line) => (line.materialId ? [line.materialId] : []))),
    ];
    const [stock, held, live, used] = await Promise.all([
      stockRepo.sumShippableByMaterial(stockOrgId, materialIds),
      reservationRepo.sumActiveByMaterial(stockOrgId, materialIds),
      reservationRepo.listActiveForProjects(stockOrgId, projectIds),
      reservationRepo.sumConsumedForProjects(stockOrgId, projectIds),
    ]);
    return withReservations(withStock(lines, stock), held, live, used);
  };

  /**
   * The project, if the vendor may read it: it must have been shared it. A project that was not
   * shared answers "not found", so it cannot be told apart from one that does not exist.
   */
  const readableProject = async (scope: DemandScope, projectId: string) => {
    await rfq.resolveInvitedVendor(projectId, scope.vendorOrgId);
    const project = await demandRepo.findProject(projectId, scope);
    if (!project)
      throw createError(404, 'Project not found', { code: 'PROJECT_NOT_FOUND' });
    return project;
  };

  /** A readable project and its lines against stock: the base of both reads below. */
  const loadProjectDemand = async (ctx: { scope: DemandScope; projectId: string }) => {
    const { scope, projectId } = ctx;
    const project = await readableProject(scope, projectId);
    const { lines, unreadFiles } = await requirementLines(scope, [projectId]);
    const [withQuantities, reservationsLocked] = await Promise.all([
      attachStock(stockOrgOf(scope), [projectId], lines),
      reservationRepo.isLocked(stockOrgOf(scope), projectId),
    ]);
    return {
      project,
      lines: withQuantities.map(toDemandLine),
      unreadFiles,
      reservationsLocked,
    };
  };

  /**
   * How much of each of the stock org's items a project needs in all — every line that matched
   * the item, summed. What a reservation is capped at: nobody holds more for a project than it
   * asks for. Gated exactly like the read, so a project the caller cannot see needs nothing.
   */
  const getProjectNeeds = async (ctx: {
    scope: DemandScope;
    projectId: string;
  }): Promise<Map<string, number>> => {
    await readableProject(ctx.scope, ctx.projectId);
    const { lines } = await requirementLines(ctx.scope, [ctx.projectId]);
    const needs = new Map<string, number>();
    for (const line of lines) {
      if (!line.materialId) continue;
      needs.set(
        line.materialId,
        (needs.get(line.materialId) ?? 0) + line.perUnitQty * line.buildQuantity,
      );
    }
    return needs;
  };

  /** One project, line by line. */
  const getProjectDemand = async (ctx: {
    scope: DemandScope;
    projectId: string;
  }): Promise<ProjectDemand> => {
    const { project, lines, unreadFiles, reservationsLocked } =
      await loadProjectDemand(ctx);
    return toProjectDemand(project, lines, unreadFiles, reservationsLocked);
  };

  /**
   * What to buy for one project: the lines with a gap, biggest first, for the export.
   *
   * The same computation as the screen, so the file and the Stock check tab can never disagree
   * about a quantity. Lines covered only after IQC are included: they are short today, and
   * whether to wait for inspection is the buyer's call, which the file's IQC column informs.
   */
  const getToBuy = async (ctx: { scope: DemandScope; projectId: string }) => {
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
   * Every project shared with a vendor at once: each one's own coverage, and the buy list across
   * all of them.
   *
   * No per-project gate call here: the project list IS the share list, read for this vendor's
   * org, so a project this vendor was never shared cannot appear in it to begin with.
   */
  const getOverview = async (ctx: {
    vendorOrgId: string;
    query: DemandOverviewQuery;
  }): Promise<DemandOverview> => {
    const scope: DemandScope = { kind: 'shared', vendorOrgId: ctx.vendorOrgId };
    const projects = await demandRepo.listSharedProjects(
      ctx.vendorOrgId,
      ctx.query.status,
    );
    const projectIds = projects.map((project) => project.projectId);
    const { lines } = await requirementLines(scope, projectIds);
    return toDemandOverview(
      projects,
      await attachStock(ctx.vendorOrgId, projectIds, lines),
      ctx.query,
    );
  };

  return { getProjectDemand, getToBuy, getOverview, getProjectNeeds };
};

export type StockDemandService = ReturnType<typeof createStockDemandService>;
