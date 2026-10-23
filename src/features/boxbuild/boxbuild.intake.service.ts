import createError from 'http-errors';
import type { Logger } from 'pino';
import type { ProjectCopyRepository } from '../project-copy/project-copy.repository.js';
import type { RelationshipsRepository } from '../relationships/relationships.repository.js';
import { referencedDocumentIds } from './boxbuild-sections/common.schema.js';
import {
  toIntakeDocument,
  toIntakeFile,
  toIntakeProject,
  toIntakeProjectRow,
} from './boxbuild.intake.dto.js';
import type { BoxBuildIntakeRepository } from './boxbuild.intake.repository.js';
import type {
  IntakeFile,
  IntakeProjectDetail,
  IntakeProjectList,
  IntakeProjectListQuery,
} from './boxbuild.intake.schema.js';
import type { BoxBuildQueriesRepository } from './boxbuild.queries.repository.js';
import type { BoxBuildQueriesService } from './boxbuild.queries.service.js';
import type { BoxBuildProjectRow, BoxBuildRepository } from './boxbuild.repository.js';
import { sectionProgress } from './boxbuild.scope.js';
import type { BoxBuildService } from './boxbuild.service.js';

/** An intake call: Elecbits' own org (from the membership) and, for a project route, the
 *  customer's project from the path. */
export interface IntakeCtx {
  callerOrgId: string;
}

export interface IntakeProjectCtx extends IntakeCtx {
  projectId: string;
}

/**
 * Elecbits' requirement intake: every customer's box build project, readable from Elecbits'
 * vendor face while it is still a DRAFT — so Elecbits can review the files and raise its gap
 * questions before the customer submits. Functions + DI.
 *
 * Deliberately NOT the RFQ gate the vendor review uses. Elecbits becomes an RFQ recipient only
 * at submit, on purpose (an RFQ raised on an empty requirement set would put a shell in every
 * vendor's inbox), and adding it earlier would open quoting and the vendor review on drafts too.
 * The gate here is narrower and different in kind:
 *
 *  - the caller's org must BE Elecbits (looked up by slug, as the project-copy gate does until
 *    `organizations.is_platform_owner` exists) — anyone else is a 403, whatever their keys;
 *  - the project's customer must hold an ACTIVE link with Elecbits as its vendor — a project of
 *    anyone else, or of a customer that removed the link, is a 404, so ids do not leak.
 */
export const createBoxBuildIntakeService = (deps: {
  repo: BoxBuildIntakeRepository;
  boxbuild: Pick<BoxBuildRepository, 'findCustomer' | 'findById'>;
  projects: Pick<BoxBuildService, 'getProject' | 'listSections'>;
  queries: Pick<BoxBuildQueriesRepository, 'countsByProjects'>;
  queriesService: Pick<BoxBuildQueriesService, 'listForOperator'>;
  relationships: Pick<RelationshipsRepository, 'isActiveLink'>;
  elecbits: Pick<ProjectCopyRepository, 'findElecbitsOrgId'>;
  /** A short-lived GET link that downloads under `filename` rather than opening in the tab. */
  presign: (key: string, filename: string) => Promise<string>;
  log: Logger;
}) => {
  const {
    repo,
    boxbuild,
    projects,
    queries,
    queriesService,
    relationships,
    elecbits,
    presign,
    log,
  } = deps;

  /** Only Elecbits works the intake. A bare dev database with no Elecbits org refuses everyone. */
  const assertOperator = async (callerOrgId: string): Promise<void> => {
    const elecbitsOrgId = await elecbits.findElecbitsOrgId();
    if (!elecbitsOrgId || elecbitsOrgId !== callerOrgId) {
      throw createError(403, 'Only Elecbits can review requirement intake', {
        code: 'BOXBUILD_INTAKE_FORBIDDEN',
      });
    }
  };

  /**
   * The project a project route is about, once the caller is known to be Elecbits and the
   * project's customer is one of its active customers. The customer is read off the project
   * itself — never the request — and every later read is scoped to it.
   */
  const resolveProject = async (ctx: IntakeProjectCtx): Promise<BoxBuildProjectRow> => {
    await assertOperator(ctx.callerOrgId);

    const customer = await boxbuild.findCustomer(ctx.projectId);
    // The same 404 for "no such project", "not a customer of yours" and "not a box build".
    const project =
      customer && (await relationships.isActiveLink(customer.org.id, ctx.callerOrgId))
        ? await boxbuild.findById(customer.org.id, ctx.projectId)
        : undefined;
    if (!project) throw createError(404, 'Project not found');
    return project;
  };

  /** Every linked customer's box build projects, with how far each form is and its queries. */
  const listProjects = async (
    ctx: IntakeCtx,
    query: IntakeProjectListQuery,
  ): Promise<IntakeProjectList> => {
    await assertOperator(ctx.callerOrgId);

    const { rows, total } = await repo.listProjects({
      vendorOrgId: ctx.callerOrgId,
      search: query.search || undefined,
      limit: query.limit,
      offset: query.offset,
    });
    const ids = rows.map((row) => row.id);
    const [addresses, counts] = await Promise.all([
      repo.listSectionAddresses(ids),
      queries.countsByProjects(ids),
    ]);

    const savedByProject = new Map<string, typeof addresses>();
    for (const address of addresses) {
      const saved = savedByProject.get(address.projectId) ?? [];
      saved.push(address);
      savedByProject.set(address.projectId, saved);
    }

    return {
      projects: rows.map((row) => {
        const { required, completed } = sectionProgress(
          row,
          savedByProject.get(row.id) ?? [],
        );
        return toIntakeProjectRow(row, { required, completed }, counts.get(row.id));
      }),
      pagination: { total, limit: query.limit, offset: query.offset },
    };
  };

  /**
   * One project as Elecbits reviews it: the project DTO the vendor RFQ view reads (without the
   * owner-only `origin` the customer's own GET adds), the customer's section DTOs, the same
   * progress the customer sees, every customer document on the project, and every query.
   */
  const getProjectDetail = async (
    ctx: IntakeProjectCtx,
  ): Promise<IntakeProjectDetail> => {
    const project = await resolveProject(ctx);
    const [dto, list, queryList] = await Promise.all([
      projects.getProject(project.orgId, project.id),
      projects.listSections(project.orgId, project.id),
      queriesService.listForOperator(project),
    ]);

    // The project's documents are the ones its sections and queries name, and only those: see
    // `listCustomerDocuments` for why a self-share onto the project is not enough.
    const namedIds = referencedDocumentIds([
      list.sections.map((section) => section.data),
      queryList.map((query) => [query.attachments, query.answerFiles]),
    ]);
    const documents = await repo.listCustomerDocuments(project.orgId, namedIds);

    // A counterparty opening a customer's draft requirements is worth a line of its own.
    log.info(
      {
        projectId: project.id,
        customerOrgId: project.orgId,
        operatorOrgId: ctx.callerOrgId,
      },
      'boxbuild intake project opened',
    );

    return {
      project: toIntakeProject(dto),
      sections: list.sections,
      progress: list.progress,
      documents: documents.map(toIntakeDocument),
      queries: queryList,
    };
  };

  /**
   * One customer document on the project, with a download link. Works before submit, unlike the
   * vendor `/files` route. 404 `BOXBUILD_FILE_NOT_FOUND` for anything not on this project,
   * without saying why.
   */
  const getProjectFile = async (
    ctx: IntakeProjectCtx,
    documentId: string,
  ): Promise<IntakeFile> => {
    const project = await resolveProject(ctx);
    const [file] = await repo.findCustomerDocuments(project.orgId, project.id, [
      documentId,
    ]);
    if (!file) {
      throw createError(404, 'File not found on this project', {
        code: 'BOXBUILD_FILE_NOT_FOUND',
      });
    }

    const downloadUrl = await presign(file.filekey, file.filename);

    log.info(
      {
        projectId: project.id,
        customerOrgId: project.orgId,
        operatorOrgId: ctx.callerOrgId,
        documentId: file.id,
      },
      'boxbuild intake file opened',
    );

    return toIntakeFile(file, downloadUrl);
  };

  return { resolveProject, listProjects, getProjectDetail, getProjectFile };
};

export type BoxBuildIntakeService = ReturnType<typeof createBoxBuildIntakeService>;
