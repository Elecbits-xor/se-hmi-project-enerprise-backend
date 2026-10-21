import createError from 'http-errors';
import type { RfqService } from '../rfq/rfq.service.js';
import { normalizeMpn } from '../../shared/helpers/helpers.js';
import type { BomFileReader } from './stock.demand.bom-reader.js';
import {
  boardNameKey,
  bomFileRequirementsFrom,
  boxBuildBomRefsFrom,
  fabRequirementFrom,
  toDemandLine,
  toDemandOverview,
  toProjectDemand,
  withMpnMatches,
  withNameMatches,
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

/**
 * Stock demand: what a project needs, held against what is on the shelf. A vendor reads the
 * projects shared with it against its own stock; an owner reads its own projects against its own.
 *
 * Two repositories, on purpose: the demand side reads projects and their requirements, and the
 * stock side is read only through the stock repository, which stays the one place stock tables
 * are touched. A shared read is gated by the RFQ share, which is type-agnostic: a vendor never
 * shared a project cannot tell it apart from one that does not exist.
 */
export const createStockDemandService = (deps: {
  demandRepo: StockDemandRepository;
  stockRepo: Pick<StockRepository, 'sumShippableByMaterial'>;
  rfq: Pick<RfqService, 'resolveInvitedVendor'>;
  readBomFile: BomFileReader;
}) => {
  const { demandRepo, stockRepo, rfq, readBomFile } = deps;

  /**
   * A box build's BOM files as rows, read from storage: its BOMs are attachments, not parsed
   * uploads. A file the project names but its owner does not own is skipped (the ids come out of
   * a jsonb payload), and a file that cannot be read is reported rather than failing the check.
   */
  const readBoxBuildBoms = async (scope: DemandScope, projects: BoxBuildBomSetsRow[]) => {
    const refsByProject = projects.map((project) => ({
      project,
      refs: boxBuildBomRefsFrom(project.bomSets, scope.kind === 'owned'),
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
   * and box build lines come out of BOM files, and a fab order is its one board, so those are
   * built here and matched in one further query per kind: by MPN for parts, by name for boards.
   * Then they are one list: nothing after this point cares where a line came from.
   */
  const requirementLines = async (
    scope: DemandScope,
    projectIds: string[],
  ): Promise<{ lines: DemandLineRow[]; unreadFiles: UnreadBomFile[] }> => {
    const stockOrgId = stockOrgOf(scope);
    const [sourcing, assemblyBoms, fabBoards, boxBuilds] = await Promise.all([
      demandRepo.listSourcingLines(projectIds, scope),
      demandRepo.listAssemblyBoms(projectIds, scope),
      demandRepo.listFabBoards(projectIds, scope),
      demandRepo.listBoxBuildBomSets(projectIds, scope),
    ]);
    const boxBuild = await readBoxBuildBoms(scope, boxBuilds);

    const partLines = [
      ...assemblyBoms.flatMap((bom) => bomFileRequirementsFrom(bom)),
      ...boxBuild.lines,
    ];
    const boardLines = fabBoards.map(fabRequirementFrom);
    const [mpnMatches, pcbMatches] = await Promise.all([
      demandRepo.matchComponentsByMpn(stockOrgId, [
        ...new Set(partLines.map((line) => normalizeMpn(line.mpn))),
      ]),
      demandRepo.matchPcbsByName(stockOrgId, [
        ...new Set(boardLines.map((line) => boardNameKey(line.mpn))),
      ]),
    ]);

    return {
      lines: [
        ...sourcing,
        ...withMpnMatches(partLines, mpnMatches),
        ...withNameMatches(boardLines, pcbMatches),
      ],
      unreadFiles: boxBuild.unreadFiles,
    };
  };

  /** The stock of every item the lines matched, read in one query. */
  const attachStock = async (stockOrgId: string, lines: DemandLineRow[]) => {
    const materialIds = [
      ...new Set(lines.flatMap((line) => (line.materialId ? [line.materialId] : []))),
    ];
    return withStock(
      lines,
      await stockRepo.sumShippableByMaterial(stockOrgId, materialIds),
    );
  };

  /** A readable project and its lines against stock: the base of both reads below. */
  const loadProjectDemand = async (ctx: { scope: DemandScope; projectId: string }) => {
    const { scope, projectId } = ctx;
    if (scope.kind === 'shared')
      await rfq.resolveInvitedVendor(projectId, scope.vendorOrgId);
    const project = await demandRepo.findProject(projectId, scope);
    if (!project)
      throw createError(404, 'Project not found', { code: 'PROJECT_NOT_FOUND' });

    const { lines, unreadFiles } = await requirementLines(scope, [projectId]);
    const withQuantities = await attachStock(stockOrgOf(scope), lines);
    return { project, lines: withQuantities.map(toDemandLine), unreadFiles };
  };

  /** One project, line by line. */
  const getProjectDemand = async (ctx: {
    scope: DemandScope;
    projectId: string;
  }): Promise<ProjectDemand> => {
    const { project, lines, unreadFiles } = await loadProjectDemand(ctx);
    return toProjectDemand(project, lines, unreadFiles);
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
    const { lines } = await requirementLines(
      scope,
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
