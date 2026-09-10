import { and, eq } from "drizzle-orm";
import type { DbClient } from "../../db/client.js";
import { boxbuildProjects, projects } from "../../db/schema/index.js";

export type BoxBuildProjectRow = typeof boxbuildProjects.$inferSelect;

export type NewBoxBuildProject = Omit<
  typeof boxbuildProjects.$inferInsert,
  "id"
>;

export const createBoxBuildRepository = (db: DbClient) => ({
  create: async (values: NewBoxBuildProject): Promise<BoxBuildProjectRow> =>
    db.transaction(async (tx) => {
      const [parent] = await tx.orm
        .insert(projects)
        .values({
          orgId: values.orgId,
          type: "boxbuild",
          createdByMembershipId: values.createdByMembershipId,
        })
        .returning({ id: projects.id });

      const [project] = await tx.orm
        .insert(boxbuildProjects)
        .values({ ...values, id: parent.id })
        .returning();

      return project;
    }),

  findById: async (
    orgId: string,
    id: string,
  ): Promise<BoxBuildProjectRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(boxbuildProjects)
      .where(
        and(eq(boxbuildProjects.id, id), eq(boxbuildProjects.orgId, orgId)),
      )
      .limit(1);
    return rows[0];
  },

  findAllByOrg: async (orgId: string): Promise<BoxBuildProjectRow[]> => {
    return db.orm
      .select()
      .from(boxbuildProjects)
      .where(eq(boxbuildProjects.orgId, orgId))
      .orderBy(boxbuildProjects.createdAt);
  },
});

export type BoxBuildRepository = ReturnType<typeof createBoxBuildRepository>;
