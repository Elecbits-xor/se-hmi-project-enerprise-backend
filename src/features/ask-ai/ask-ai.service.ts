import createError from 'http-errors';
import type { Logger } from 'pino';
import type { DbClient } from '../../db/client.js';
import type { ProjectCopyRepository } from '../project-copy/project-copy.repository.js';
import { toAskAiProjectList, toProjectAskAi } from './ask-ai.dto.js';
import { createAskAiRepository, type AskAiRepository } from './ask-ai.repository.js';
import type { AskAiProjectList, ProjectAskAi } from './ask-ai.types.js';

/** A switch: the caller's own vendor org and membership, and the project from the path. */
export interface AskAiSwitchCtx {
  callerOrgId: string;
  membershipId: string;
  projectId: string;
}

/**
 * Xoro, the Ask AI assistant, per project. Functions + DI.
 *
 * Off everywhere until Elecbits turns it on, one project at a time, so nobody meets the assistant
 * before it has been tested. The switch has two rules on top of the route's `ask-ai:manage` gate:
 *
 *  - only the Elecbits org flips it (looked up by slug, as the project-copy gate does until
 *    `organizations.is_platform_owner` exists) — any other org is a 403 ASK_AI_FORBIDDEN,
 *    whatever its keys;
 *  - only on a project Elecbits already reaches: its own, or one shared with it through an RFQ.
 *    Anything else is the 404 an unknown id gets, so the answer says nothing of which.
 *
 * A switch is one transaction that locks the project row and, only when the value changes, writes
 * it with its `project_ask_ai_events` row — the audit trail, there being no `audit_log` table.
 * `db` is a dependency for that reason.
 */
export const createAskAiService = (deps: {
  db: DbClient;
  repo: AskAiRepository;
  elecbits: Pick<ProjectCopyRepository, 'findElecbitsOrgId'>;
  log: Logger;
}) => {
  const { db, repo, elecbits, log } = deps;

  /** Turn Xoro on or off for one project; the answer is the switch after the request. */
  const setForProject = async (
    ctx: AskAiSwitchCtx,
    enabled: boolean,
  ): Promise<ProjectAskAi> => {
    const elecbitsOrgId = await elecbits.findElecbitsOrgId();
    // A bare dev database with no Elecbits org refuses everyone.
    if (!elecbitsOrgId || elecbitsOrgId !== ctx.callerOrgId) {
      throw createError(403, 'Only Elecbits can turn Xoro on or off for a project', {
        code: 'ASK_AI_FORBIDDEN',
      });
    }

    const { project, changed } = await db.transaction(async (tx) => {
      const askAi = createAskAiRepository(tx);
      const project = await askAi.lockReachableProject(ctx.callerOrgId, ctx.projectId);
      if (!project) {
        throw createError(404, 'Project not found', { code: 'PROJECT_NOT_FOUND' });
      }
      // Setting the value it already holds changes nothing, so it records nothing either: one
      // event per real change keeps the history a list of decisions, not of clicks.
      if (project.askAiEnabled === enabled) return { project, changed: false };

      await askAi.setAskAiEnabled(project.id, enabled);
      await askAi.insertEvent({
        projectId: project.id,
        orgId: project.orgId,
        actorOrgId: ctx.callerOrgId,
        actorMembershipId: ctx.membershipId,
        enabled,
      });
      return { project, changed: true };
    });

    log.info(
      {
        projectId: project.id,
        projectOrgId: project.orgId,
        enabled,
        changed,
        actorMembershipId: ctx.membershipId,
      },
      'project ask ai switched',
    );
    return toProjectAskAi({ id: project.id, askAiEnabled: enabled });
  };

  /**
   * The projects with Xoro on that the user reaches through any of their memberships — what the
   * client renders the widget on. Ids only, and every one already visible to the user's org.
   */
  const listEnabledProjects = async (userId: string): Promise<AskAiProjectList> => {
    const projectIds = await repo.listEnabledProjectIds(userId);
    log.debug({ userId, projects: projectIds.length }, 'ask ai projects read');
    return toAskAiProjectList(projectIds);
  };

  return { setForProject, listEnabledProjects };
};

export type AskAiService = ReturnType<typeof createAskAiService>;
