import { and, eq, exists, inArray, or } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  memberships,
  projectAskAiEvents,
  projects,
  rfqRecipients,
  type NewProjectAskAiEvent,
} from '../../db/schema/index.js';

/** A project as the switch reads it: whose it is, and where its switch stands. */
export interface AskAiProjectRow {
  id: string;
  orgId: string;
  askAiEnabled: boolean;
}

/**
 * Xoro data access — the only place `projects.ask_ai_enabled` and its events are read or written.
 *
 * "Reaches a project" means the same thing in both reads: the org owns it, or it was shared with
 * the org through an RFQ (an `rfq_recipients` row naming the org as the vendor) — the relation
 * every vendor route already gates on.
 */
export const createAskAiRepository = (db: DbClient) => ({
  /**
   * The project `orgId` reaches, locked until the transaction ends, so two switches at once are
   * applied one after the other and each sees the value the other left. Undefined for any other
   * project, which the service answers as the same 404 as an id that does not exist.
   */
  lockReachableProject: async (
    orgId: string,
    projectId: string,
  ): Promise<AskAiProjectRow | undefined> => {
    const sharedWithOrg = db.orm
      .select({ projectId: rfqRecipients.projectId })
      .from(rfqRecipients)
      .where(
        and(
          eq(rfqRecipients.projectId, projects.id),
          eq(rfqRecipients.vendorOrgId, orgId),
        ),
      );
    const [row] = await db.orm
      .select({
        id: projects.id,
        orgId: projects.orgId,
        askAiEnabled: projects.askAiEnabled,
      })
      .from(projects)
      .where(
        and(
          eq(projects.id, projectId),
          or(eq(projects.orgId, orgId), exists(sharedWithOrg)),
        ),
      )
      .limit(1)
      .for('update');
    return row;
  },

  setAskAiEnabled: async (projectId: string, enabled: boolean): Promise<void> => {
    await db.orm
      .update(projects)
      .set({ askAiEnabled: enabled, updatedAt: new Date() })
      .where(eq(projects.id, projectId));
  },

  insertEvent: async (event: NewProjectAskAiEvent): Promise<void> => {
    await db.orm.insert(projectAskAiEvents).values(event);
  },

  /**
   * Ids of the projects with Xoro on that `userId` reaches through any of their memberships, on
   * any face. One statement, so the answer is a single snapshot rather than one read per org.
   */
  listEnabledProjectIds: async (userId: string): Promise<string[]> => {
    const userOrgIds = db.orm
      .select({ orgId: memberships.orgId })
      .from(memberships)
      .where(eq(memberships.userId, userId));
    const sharedWithUserOrgs = db.orm
      .select({ projectId: rfqRecipients.projectId })
      .from(rfqRecipients)
      .where(inArray(rfqRecipients.vendorOrgId, userOrgIds));
    const rows = await db.orm
      .select({ id: projects.id })
      .from(projects)
      .where(
        and(
          eq(projects.askAiEnabled, true),
          or(
            inArray(projects.orgId, userOrgIds),
            inArray(projects.id, sharedWithUserOrgs),
          ),
        ),
      );
    return rows.map((row) => row.id);
  },
});

export type AskAiRepository = ReturnType<typeof createAskAiRepository>;
