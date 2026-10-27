import createError from 'http-errors';
import { toProjectReference } from './project-references.dto.js';
import type {
  ProjectReferenceRepository,
  ProjectSummary,
} from './project-references.repository.js';
import type {
  CreateProjectReferenceInput,
  ProjectReferenceListDto,
} from './project-references.schema.js';

/**
 * Project references: a customer's private note that two of their own projects belong together
 * (docs/43).
 *
 * Every rule here is about ACCESS, never about taxonomy. Any project may reference any other of
 * the same org, of any kind — a sourcing project may point at a box build. What a customer
 * relates to what is their business.
 */

type Ctx = { orgId: string; membershipId?: string };

export const createProjectReferenceService = (deps: {
  repo: ProjectReferenceRepository;
}) => {
  const { repo } = deps;

  /** Both ends of every row on this project, named. */
  const listForProject = async (
    ctx: Ctx,
    projectId: string,
  ): Promise<ProjectReferenceListDto> => {
    if (!(await repo.ownsProject(ctx.orgId, projectId))) {
      throw createError(404, 'Project not found', { code: 'PROJECT_NOT_FOUND' });
    }

    const rows = await repo.listForProject(ctx.orgId, projectId);
    if (rows.length === 0) return { items: [] };

    /*
     * The ids to name: the OTHER end of each row, whichever side that is. One per row — the
     * unordered-pair index means two projects can be linked only once, so the same project
     * cannot appear twice in this list.
     */
    const otherIds = rows.map((row) =>
      row.projectId === projectId ? row.referencedProjectId : row.projectId,
    );
    const summaries = new Map<string, ProjectSummary>(
      (await repo.findProjectSummaries(otherIds)).map((s) => [s.id, s]),
    );

    return {
      items: rows
        .map((row) => toProjectReference(row, projectId, summaries))
        .filter((item): item is NonNullable<typeof item> => item !== null),
    };
  };

  /**
   * Point one project at another.
   *
   * One function, five callers: this feature's own `POST`, and the four project-create paths
   * that offer linking at creation (docs/43 §8). Shared deliberately — the create path
   * validating ownership one way and this endpoint another is exactly the split that leaves a
   * hole on one side only.
   *
   * It takes no transaction, and could not usefully use one: every create service delegates to
   * a repository that opens and closes its own, so there is none to join. The create paths call
   * `assertTargetOwned` first instead, which turns the only realistic failure — naming a project
   * you do not own — into a 404 before anything is written.
   */
  const addReference = async (
    ctx: Ctx,
    input: { projectId: string } & CreateProjectReferenceInput,
  ): Promise<{ id: string }> => {
    // A project cannot reference itself. The CHECK constraint backs this up; refusing here names
    // the mistake instead of surfacing a constraint violation.
    if (input.projectId === input.referencedProjectId) {
      throw createError(400, 'A project cannot be linked to itself', {
        code: 'PROJECT_REFERENCE_SELF',
      });
    }

    /*
     * Both ends must belong to the caller. Checked separately so the owning project answers
     * "project not found" and the target answers its own 404 — a caller who mistypes the one in
     * the URL and a caller who picks a project they do not own are making different mistakes.
     *
     * 404 rather than 403 on the target: a 403 would confirm that someone else's project exists
     * at that id, which the caller has no business learning.
     */
    if (!(await repo.ownsProject(ctx.orgId, input.projectId))) {
      throw createError(404, 'Project not found', { code: 'PROJECT_NOT_FOUND' });
    }
    if (!(await repo.ownsProject(ctx.orgId, input.referencedProjectId))) {
      throw createError(404, 'The project you are linking to was not found', {
        code: 'PROJECT_REFERENCE_TARGET_NOT_FOUND',
      });
    }

    /*
     * Already linked, in EITHER direction — A→B and B→A are the same statement, so the second
     * is a repeat rather than a new fact (docs/43 §4).
     *
     * Answered here so the caller gets a sentence and the id of the link that already exists,
     * instead of the unique index rejecting it as a constraint violation. The index is still
     * what makes the rule true; this makes it explicable.
     */
    const existing = await repo.findExistingPair(
      ctx.orgId,
      input.projectId,
      input.referencedProjectId,
    );
    if (existing) {
      throw createError(409, 'These projects are already linked', {
        code: 'PROJECT_REFERENCE_EXISTS',
        details: { referenceId: existing.id },
      });
    }

    const row = await repo.insert({
      orgId: ctx.orgId,
      projectId: input.projectId,
      referencedProjectId: input.referencedProjectId,
      note: input.note ?? null,
      createdByMembershipId: ctx.membershipId ?? null,
    });

    return { id: row.id };
  };

  /**
   * Is this a project the caller can be linked to? Throws if not.
   *
   * For the project-CREATE path, which offers "link this new project to an existing one"
   * (docs/43 §8). It runs **before** the project is created, which is the whole point: the
   * realistic failure is naming a project you do not own, and catching it first means the
   * caller gets a 404 instead of a project they did not ask for with no link on it.
   *
   * What it deliberately does NOT do is make the two writes atomic. The create services each
   * delegate to a repository that opens its own transaction, so there is no service-level
   * transaction to join without reshaping four of them. After this check the only way the
   * second write fails is an infrastructure error — which leaves a project with no link, not a
   * wrong one, and is fixed by linking it by hand.
   */
  const assertTargetOwned = async (
    ctx: Ctx,
    referencedProjectId: string,
  ): Promise<void> => {
    if (!(await repo.ownsProject(ctx.orgId, referencedProjectId))) {
      throw createError(404, 'The project you are linking to was not found', {
        code: 'PROJECT_REFERENCE_TARGET_NOT_FOUND',
      });
    }
  };

  const removeReference = async (ctx: Ctx, referenceId: string): Promise<void> => {
    if (!(await repo.remove(ctx.orgId, referenceId))) {
      throw createError(404, 'Link not found', { code: 'PROJECT_REFERENCE_NOT_FOUND' });
    }
  };

  return { listForProject, addReference, assertTargetOwned, removeReference };
};

export type ProjectReferenceService = ReturnType<typeof createProjectReferenceService>;
