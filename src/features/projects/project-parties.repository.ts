import { and, eq } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbClient } from '../../db/client.js';
import {
  memberships,
  organizations,
  projectLinks,
  projects,
  users,
} from '../../db/schema/index.js';
import type { ProjectCustomer, ProjectOrigin } from './project-parties.schema.js';

/**
 * The parties a project response names: its customer (owner org + creator) and, for a copy, the
 * project and customer it was copied from. Read off the base `projects` row, which every kind has,
 * so one query serves sourcing, assembly, fabrication and box build alike.
 *
 * Each kind's repository exposes these as its own `findCustomer` / `findOrigin`, so the services
 * keep the one repository they already take.
 */

const originProject = alias(projects, 'origin_project');

// One row's owner and creator as a customer block. The creator is a left join: a removed
// membership leaves the project with no one to name rather than no row.
const customerOf = (row: {
  orgId: string;
  orgName: string;
  membershipId: string | null;
  memberName: string | null;
}): ProjectCustomer => ({
  org: { id: row.orgId, name: row.orgName },
  createdByMembership: row.membershipId
    ? { id: row.membershipId, name: row.memberName }
    : null,
});

export const createProjectPartiesRepository = (db: DbClient) => ({
  /** The project's own customer. Undefined only for an id with no project row. */
  findCustomer: async (projectId: string): Promise<ProjectCustomer | undefined> => {
    const [row] = await db.orm
      .select({
        orgId: projects.orgId,
        orgName: organizations.name,
        membershipId: memberships.id,
        memberName: users.fullName,
      })
      .from(projects)
      .innerJoin(organizations, eq(organizations.id, projects.orgId))
      .leftJoin(memberships, eq(memberships.id, projects.createdByMembershipId))
      .leftJoin(users, eq(users.id, memberships.userId))
      .where(eq(projects.id, projectId))
      .limit(1);
    return row ? customerOf(row) : undefined;
  },

  /**
   * The project this one was copied from, or null. Scoped to the copy's owner (`orgId`): the link
   * is only ever read by the org that made the copy.
   */
  findOrigin: async (projectId: string, orgId: string): Promise<ProjectOrigin> => {
    const [row] = await db.orm
      .select({
        projectId: originProject.id,
        orgId: originProject.orgId,
        orgName: organizations.name,
        membershipId: memberships.id,
        memberName: users.fullName,
      })
      .from(projectLinks)
      .innerJoin(originProject, eq(originProject.id, projectLinks.originProjectId))
      .innerJoin(organizations, eq(organizations.id, originProject.orgId))
      .leftJoin(memberships, eq(memberships.id, originProject.createdByMembershipId))
      .leftJoin(users, eq(users.id, memberships.userId))
      .where(
        and(eq(projectLinks.copyProjectId, projectId), eq(projectLinks.copyOrgId, orgId)),
      )
      .limit(1);
    return row ? { projectId: row.projectId, customer: customerOf(row) } : null;
  },
});

export type ProjectPartiesRepository = ReturnType<typeof createProjectPartiesRepository>;
