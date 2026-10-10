import { and, asc, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { alias, type AnyPgColumn } from 'drizzle-orm/pg-core';
import type { DbClient } from '../../db/client.js';
import {
  assemblyProjects,
  boxbuildProjects,
  sourcingProjects,
  fabProjects,
  memberships,
  organizations,
  rfqRecipients,
  projectLinks,
  projects,
  users,
} from '../../db/schema/index.js';
import type {
  BomType,
  ProjectType,
  RfqRecipientStatus,
} from '../../shared/constants/constants.js';

/** Escape LIKE/ILIKE metacharacters so a user's `%`/`_` are matched literally, not as
 *  wildcards (`\` is Postgres's default ILIKE escape char). */
const likePattern = (term: string): string =>
  `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

/** A uuid column has no ILIKE. Match its stored text, hyphenated, so a pasted id or a prefix hits. */
const idMatches = (column: AnyPgColumn, term: string) =>
  ilike(sql`cast(${column} as text)`, likePattern(term));

/**
 * Where a project was copied FROM, for the caller's own list.
 *
 * Elecbits copies a customer's project into one of its own and then buys against it (note 38).
 * The copy is an ordinary project, so without this it is indistinguishable from work Elecbits
 * started itself — and once there are thirty of them, all inheriting the customer's project name,
 * nobody can tell which is which.
 *
 * ⚠️ **This belongs on a LIST the caller owns, and nowhere a vendor can reach.** It names another
 * company's project. The list is org-scoped, so only the copy's owner ever sees it. The project
 * DETAIL is NOT safe: `GET /vendor/orgs/:orgId/rfq/projects/:projectId` reuses the customer's
 * detail fetcher and hands it to the vendor (see the TODO in `rfq.controller`), so anything added
 * there would reach the sub-vendor the copy was made to protect the customer from. Note 38 §3.5.
 *
 * The join is scoped to the CALLER's links, so every other org reads null — not by a rule someone
 * has to remember, but because they have no links to read. It adds no rows:
 * `uq_project_links_origin_copy_org` makes (origin, copy_org) unique, and `copy_project_id` is
 * unique in practice for the same reason.
 */
const originLinkJoin = (idColumn: AnyPgColumn, orgId: string) =>
  and(eq(projectLinks.copyProjectId, idColumn), eq(projectLinks.copyOrgId, orgId));

/**
 * Two more hops off that link, to name the org a copy was made for: the origin project, then
 * whoever owns it. Aliases because the origin is another row of `projects` — which one query
 * below already selects FROM — and its owner another row of `organizations`.
 */
const originProject = alias(projects, 'origin_project');
const originOwner = alias(organizations, 'origin_owner');

/**
 * And the person who created that origin project, for the copy's owner to see who at the
 * customer started it. The copy's own `createdByMembership` cannot answer that: it is whoever
 * made the copy — usually nobody, since the copy is made automatically when the customer creates
 * the project.
 *
 * The origin is the same KIND as the copy (a copy of a sourcing project is a sourcing project), so each
 * per-type list joins its own table's alias; the cross-type list joins all four and coalesces.
 * Read through the same caller-scoped link as `originOrg`, so it is null on exactly the same
 * terms — and, like it, it belongs on the LIST only (see `originLinkJoin`).
 */
const originCs = alias(sourcingProjects, 'origin_cs');
const originAssembly = alias(assemblyProjects, 'origin_assembly');
const originFab = alias(fabProjects, 'origin_fab');
const originBoxbuild = alias(boxbuildProjects, 'origin_boxbuild');
const originMembership = alias(memberships, 'origin_membership');
const originUser = alias(users, 'origin_user');

/**
 * Projects data access. Each project TYPE lives in its own table, so this layer has
 * one query per source; the service picks the source(s) from the `type` filter and
 * tags each row.
 */

/** The type-agnostic summary columns, shared by every source query. */
export interface ProjectSummaryRow {
  id: string;
  orgId: string;
  name: string;
  description: string | null;
  createdByMembershipId: string | null;
  createdByName: string | null; // the creator's full name (null if the membership is gone)
  createdAt: Date;
  updatedAt: Date;
  /** The project this one was copied FROM — null for anything that is not a copy, and for
   *  every org but the one that made it. See `originLinkJoin`. */
  originProjectId: string | null;
  /** The org that owns that project — the customer a copy was made for. Null on the same terms
   *  as `originProjectId`, so the two always appear together. */
  originOrgId: string | null;
  originOrgName: string | null;
  /** Who created the ORIGIN project (a customer member), and their name. Null on the same
   *  terms as `originProjectId`, and the name also null if the membership is gone. */
  originCreatedByMembershipId: string | null;
  originCreatedByName: string | null;
  /*
   * Which kind of BOM a SOURCING project holds — electrical, mechanical or other.
   *
   * Optional AND nullable, for two different reasons: the per-kind sourcing query omits it for
   * every other kind (optional), while the cross-kind query left-joins `sourcing_projects` and
   * so yields null for a fabrication or assembly row (nullable).
   *
   * Either way it never reaches a client: the published union puts `bomType` on the
   * `component_sourcing` variant only, so no other kind can carry an empty one.
   */
  bomType?: BomType | null;
}

/** A page of summary rows plus the total matching the filter (for the envelope). */
export interface ProjectPage {
  rows: ProjectSummaryRow[];
  total: number;
}

/** The cross-type variant: the same summary row, tagged with its kind (from the parent). */
export type AllProjectRow = ProjectSummaryRow & { type: ProjectType };
/*
 * One row of the admin console's project list.
 *
 * Thinner than AllProjectRow on purpose: the console lists what a project IS and whose it is,
 * and the copy-origin chain it does not show has no business being selected for it.
 */
export interface AdminProjectRow {
  id: string;
  orgId: string;
  type: ProjectType;
  name: string;
  description: string | null;
  createdAt: Date;
  updatedAt: Date;
  // The org that OWNS the project: ours on an owned row, the sharing customer's on a shared one.
  ownerOrgName: string;
  createdByName: string | null;
  source: 'owned' | 'shared';
  relation: 'own' | 'copy' | 'rfq';
  copyProjectId: string | null;
  originProjectId: string | null;
  originOrgName: string | null;
}

export interface AdminProjectPage {
  rows: AdminProjectRow[];
  total: number;
}

export interface AllProjectPage {
  rows: AllProjectRow[];
  total: number;
}

// The admin list's creator columns, kept apart from the `memberships` its ownership checks read.
const creatorMembership = alias(memberships, 'creator_membership');
const creatorUser = alias(users, 'creator_user');

export const createProjectsRepository = (db: DbClient) => ({
  /** Whether a project of any kind exists in the org — used to validate a foreign id
   *  (e.g. a checkout's projectId) belongs to the caller before it's referenced. */
  findById: async (orgId: string, id: string): Promise<{ id: string } | undefined> => {
    const rows = await db.orm
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, id), eq(projects.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  /** A project's id + kind (from the supertype), scoped to the org — the dispatch key for
   *  fetching its kind-specific detail. Undefined if the org doesn't own such a project. */
  findByIdWithType: async (
    orgId: string,
    id: string,
  ): Promise<{ id: string; type: ProjectType } | undefined> => {
    const rows = await db.orm
      .select({ id: projects.id, type: projects.type })
      .from(projects)
      .where(and(eq(projects.id, id), eq(projects.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  /**
   * A page of component-sourcing projects for an org, newest first. Scoped by org_id
   * (tenant isolation), and returns the total so the caller can build the page
   * envelope without a second round of its own.
   */
  listSourcing: async (
    orgId: string,
    opts: {
      search?: string;
      sort: 'asc' | 'desc';
      limit: number;
      offset: number;
    },
  ): Promise<ProjectPage> => {
    const dir = opts.sort === 'asc' ? asc : desc;
    // Org scope always; a non-empty search additionally matches name, description, or the
    // project id (case-insensitive). Applied to BOTH the page and the count so `total`
    // reflects the filter. `undefined` conditions are ignored by `and`/`or`.
    const scope = and(
      eq(sourcingProjects.orgId, orgId),
      opts.search
        ? or(
            ilike(sourcingProjects.name, likePattern(opts.search)),
            ilike(sourcingProjects.description, likePattern(opts.search)),
            idMatches(sourcingProjects.id, opts.search),
          )
        : undefined,
    );
    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select({
          id: sourcingProjects.id,
          orgId: sourcingProjects.orgId,
          name: sourcingProjects.name,
          description: sourcingProjects.description,
          createdByMembershipId: sourcingProjects.createdByMembershipId,
          createdByName: users.fullName,
          bomType: sourcingProjects.bomType,
          createdAt: sourcingProjects.createdAt,
          updatedAt: sourcingProjects.updatedAt,
          originProjectId: projectLinks.originProjectId,
          originOrgId: originOwner.id,
          originOrgName: originOwner.name,
          originCreatedByMembershipId: originCs.createdByMembershipId,
          originCreatedByName: originUser.fullName,
        })
        .from(sourcingProjects)
        // Resolve the creator's name via membership -> user (left: the membership may be gone).
        .leftJoin(memberships, eq(memberships.id, sourcingProjects.createdByMembershipId))
        .leftJoin(users, eq(users.id, memberships.userId))
        .leftJoin(projectLinks, originLinkJoin(sourcingProjects.id, orgId))
        .leftJoin(originProject, eq(originProject.id, projectLinks.originProjectId))
        .leftJoin(originOwner, eq(originOwner.id, originProject.orgId))
        // The origin's creator: the origin row, then its member, then that member's user.
        .leftJoin(originCs, eq(originCs.id, projectLinks.originProjectId))
        .leftJoin(
          originMembership,
          eq(originMembership.id, originCs.createdByMembershipId),
        )
        .leftJoin(originUser, eq(originUser.id, originMembership.userId))
        .where(scope)
        // id is the unique tiebreaker: created_at can tie (same-ms inserts), and with
        // offset paging a non-unique sort key can skip or duplicate rows across pages.
        // Both keys follow `dir` so the order is total and matches the cross-type merge.
        .orderBy(dir(sourcingProjects.createdAt), dir(sourcingProjects.id))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(sourcingProjects)
        .where(scope),
    ]);
    return { rows, total };
  },

  /**
   * A page of PCB-assembly projects for an org, newest first. Same contract as
   * listSourcing — the two are deliberately parallel, since each project
   * kind pages its own detail table (see projects.source.ts).
   */
  listPcbAssembly: async (
    orgId: string,
    opts: {
      search?: string;
      sort: 'asc' | 'desc';
      limit: number;
      offset: number;
    },
  ): Promise<ProjectPage> => {
    const dir = opts.sort === 'asc' ? asc : desc;
    const scope = and(
      eq(assemblyProjects.orgId, orgId),
      opts.search
        ? or(
            ilike(assemblyProjects.name, likePattern(opts.search)),
            ilike(assemblyProjects.description, likePattern(opts.search)),
            idMatches(assemblyProjects.id, opts.search),
          )
        : undefined,
    );
    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select({
          id: assemblyProjects.id,
          orgId: assemblyProjects.orgId,
          name: assemblyProjects.name,
          description: assemblyProjects.description,
          createdByMembershipId: assemblyProjects.createdByMembershipId,
          createdByName: users.fullName,
          createdAt: assemblyProjects.createdAt,
          updatedAt: assemblyProjects.updatedAt,
          originProjectId: projectLinks.originProjectId,
          originOrgId: originOwner.id,
          originOrgName: originOwner.name,
          originCreatedByMembershipId: originAssembly.createdByMembershipId,
          originCreatedByName: originUser.fullName,
        })
        .from(assemblyProjects)
        .leftJoin(memberships, eq(memberships.id, assemblyProjects.createdByMembershipId))
        .leftJoin(users, eq(users.id, memberships.userId))
        .leftJoin(projectLinks, originLinkJoin(assemblyProjects.id, orgId))
        .leftJoin(originProject, eq(originProject.id, projectLinks.originProjectId))
        .leftJoin(originOwner, eq(originOwner.id, originProject.orgId))
        // The origin's creator: the origin row, then its member, then that member's user.
        .leftJoin(originAssembly, eq(originAssembly.id, projectLinks.originProjectId))
        .leftJoin(
          originMembership,
          eq(originMembership.id, originAssembly.createdByMembershipId),
        )
        .leftJoin(originUser, eq(originUser.id, originMembership.userId))
        .where(scope)
        .orderBy(dir(assemblyProjects.createdAt), dir(assemblyProjects.id))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(assemblyProjects)
        .where(scope),
    ]);
    return { rows, total };
  },

  /**
   * A page of PCB-fabrication projects for an org. Third clone of the same contract —
   * each kind pages its own detail table (see projects.source.ts).
   */
  listFabrication: async (
    orgId: string,
    opts: {
      search?: string;
      sort: 'asc' | 'desc';
      limit: number;
      offset: number;
    },
  ): Promise<ProjectPage> => {
    const dir = opts.sort === 'asc' ? asc : desc;
    const scope = and(
      eq(fabProjects.orgId, orgId),
      opts.search
        ? or(
            ilike(fabProjects.name, likePattern(opts.search)),
            ilike(fabProjects.description, likePattern(opts.search)),
            idMatches(fabProjects.id, opts.search),
          )
        : undefined,
    );
    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select({
          id: fabProjects.id,
          orgId: fabProjects.orgId,
          name: fabProjects.name,
          description: fabProjects.description,
          createdByMembershipId: fabProjects.createdByMembershipId,
          createdByName: users.fullName,
          createdAt: fabProjects.createdAt,
          updatedAt: fabProjects.updatedAt,
          originProjectId: projectLinks.originProjectId,
          originOrgId: originOwner.id,
          originOrgName: originOwner.name,
          originCreatedByMembershipId: originFab.createdByMembershipId,
          originCreatedByName: originUser.fullName,
        })
        .from(fabProjects)
        // Resolve the creator's name via membership -> user (left: the membership may be gone).
        .leftJoin(memberships, eq(memberships.id, fabProjects.createdByMembershipId))
        .leftJoin(users, eq(users.id, memberships.userId))
        .leftJoin(projectLinks, originLinkJoin(fabProjects.id, orgId))
        .leftJoin(originProject, eq(originProject.id, projectLinks.originProjectId))
        .leftJoin(originOwner, eq(originOwner.id, originProject.orgId))
        // The origin's creator: the origin row, then its member, then that member's user.
        .leftJoin(originFab, eq(originFab.id, projectLinks.originProjectId))
        .leftJoin(
          originMembership,
          eq(originMembership.id, originFab.createdByMembershipId),
        )
        .leftJoin(originUser, eq(originUser.id, originMembership.userId))
        .where(scope)
        .orderBy(dir(fabProjects.createdAt), dir(fabProjects.id))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(fabProjects)
        .where(scope),
    ]);
    return { rows, total };
  },

  /**
   * A page of Box Build projects for an org. Same contract as the other per-kind lists —
   * the display name lives on `project_name`, mapped to the shared `name` summary field.
   */
  listBoxBuild: async (
    orgId: string,
    opts: {
      search?: string;
      sort: 'asc' | 'desc';
      limit: number;
      offset: number;
    },
  ): Promise<ProjectPage> => {
    const dir = opts.sort === 'asc' ? asc : desc;
    const scope = and(
      eq(boxbuildProjects.orgId, orgId),
      opts.search
        ? or(
            ilike(boxbuildProjects.projectName, likePattern(opts.search)),
            ilike(boxbuildProjects.description, likePattern(opts.search)),
            idMatches(boxbuildProjects.id, opts.search),
          )
        : undefined,
    );
    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select({
          id: boxbuildProjects.id,
          orgId: boxbuildProjects.orgId,
          name: boxbuildProjects.projectName,
          description: boxbuildProjects.description,
          createdByMembershipId: boxbuildProjects.createdByMembershipId,
          createdByName: users.fullName,
          createdAt: boxbuildProjects.createdAt,
          updatedAt: boxbuildProjects.updatedAt,
          originProjectId: projectLinks.originProjectId,
          originOrgId: originOwner.id,
          originOrgName: originOwner.name,
          originCreatedByMembershipId: originBoxbuild.createdByMembershipId,
          originCreatedByName: originUser.fullName,
        })
        .from(boxbuildProjects)
        .leftJoin(memberships, eq(memberships.id, boxbuildProjects.createdByMembershipId))
        .leftJoin(users, eq(users.id, memberships.userId))
        .leftJoin(projectLinks, originLinkJoin(boxbuildProjects.id, orgId))
        .leftJoin(originProject, eq(originProject.id, projectLinks.originProjectId))
        .leftJoin(originOwner, eq(originOwner.id, originProject.orgId))
        // The origin's creator: the origin row, then its member, then that member's user.
        .leftJoin(originBoxbuild, eq(originBoxbuild.id, projectLinks.originProjectId))
        .leftJoin(
          originMembership,
          eq(originMembership.id, originBoxbuild.createdByMembershipId),
        )
        .leftJoin(originUser, eq(originUser.id, originMembership.userId))
        .where(scope)
        .orderBy(dir(boxbuildProjects.createdAt), dir(boxbuildProjects.id))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(boxbuildProjects)
        .where(scope),
    ]);
    return { rows, total };
  },

  /**
   * A page of the org's projects of EVERY kind, driven by the `projects` supertype so the
   * sort + pagination happen on one table that holds all kinds (correct at any depth). The
   * detail tables are joined only to surface the display fields — `name`/`description` live
   * there, so a search filters on the coalesced value. `type` comes from the parent; each
   * row is tagged with it so the service can map it to the right summary variant.
   */
  listAll: async (
    orgId: string,
    opts: {
      search?: string;
      sort: 'asc' | 'desc';
      limit: number;
      offset: number;
    },
  ): Promise<AllProjectPage> => {
    const dir = opts.sort === 'asc' ? asc : desc;
    // One coalesce per display field, across every detail table: exactly one of them is
    // non-null for a given project, since a project has exactly one detail row.
    const name = sql<string>`coalesce(${sourcingProjects.name}, ${assemblyProjects.name}, ${fabProjects.name}, ${boxbuildProjects.projectName})`;
    const description = sql<
      string | null
    >`coalesce(${sourcingProjects.description}, ${assemblyProjects.description}, ${fabProjects.description}, ${boxbuildProjects.description})`;
    const createdBy = sql<
      string | null
    >`coalesce(${sourcingProjects.createdByMembershipId}, ${assemblyProjects.createdByMembershipId}, ${fabProjects.createdByMembershipId}, ${boxbuildProjects.createdByMembershipId})`;
    // Same idea for the ORIGIN's creator, across the four origin aliases. Null unless this row is
    // a copy, because every origin alias is joined through the caller's own link.
    const originCreator = sql<
      string | null
    >`coalesce(${originCs.createdByMembershipId}, ${originAssembly.createdByMembershipId}, ${originFab.createdByMembershipId}, ${originBoxbuild.createdByMembershipId})`;

    // org scope always; a search matches the project id, or the coalesced name OR description
    // of whichever detail table this project lives in.
    const scope = and(
      eq(projects.orgId, orgId),
      opts.search
        ? sql`(${name} ILIKE ${likePattern(opts.search)} OR ${description} ILIKE ${likePattern(opts.search)} OR cast(${projects.id} as text) ILIKE ${likePattern(opts.search)})`
        : undefined,
    );

    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select({
          id: projects.id,
          orgId: projects.orgId,
          type: projects.type,
          name,
          description,
          createdByMembershipId: createdBy,
          createdByName: users.fullName,
          createdAt: projects.createdAt,
          updatedAt: projects.updatedAt,
          originProjectId: projectLinks.originProjectId,
          originOrgId: originOwner.id,
          originOrgName: originOwner.name,
          originCreatedByMembershipId: originCreator,
          originCreatedByName: originUser.fullName,
          // Null for every other kind; the DTO drops it rather than publishing a null.
          bomType: sourcingProjects.bomType,
        })
        .from(projects)
        .leftJoin(sourcingProjects, eq(sourcingProjects.id, projects.id))
        .leftJoin(assemblyProjects, eq(assemblyProjects.id, projects.id))
        .leftJoin(fabProjects, eq(fabProjects.id, projects.id))
        .leftJoin(boxbuildProjects, eq(boxbuildProjects.id, projects.id))
        // The creator lives on whichever detail table (coalesced above); resolve its name
        // through membership -> user. Joined after every detail table so `createdBy` is
        // defined.
        .leftJoin(memberships, eq(memberships.id, createdBy))
        .leftJoin(users, eq(users.id, memberships.userId))
        .leftJoin(projectLinks, originLinkJoin(projects.id, orgId))
        .leftJoin(originProject, eq(originProject.id, projectLinks.originProjectId))
        .leftJoin(originOwner, eq(originOwner.id, originProject.orgId))
        // The origin is one of four kinds; join each and coalesce (`originCreator` above).
        .leftJoin(originCs, eq(originCs.id, projectLinks.originProjectId))
        .leftJoin(originAssembly, eq(originAssembly.id, projectLinks.originProjectId))
        .leftJoin(originFab, eq(originFab.id, projectLinks.originProjectId))
        .leftJoin(originBoxbuild, eq(originBoxbuild.id, projectLinks.originProjectId))
        .leftJoin(originMembership, eq(originMembership.id, originCreator))
        .leftJoin(originUser, eq(originUser.id, originMembership.userId))
        .where(scope)
        // Both keys follow `dir` on the PARENT, so the order is total and stable.
        .orderBy(dir(projects.createdAt), dir(projects.id))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(projects)
        .leftJoin(sourcingProjects, eq(sourcingProjects.id, projects.id))
        .leftJoin(assemblyProjects, eq(assemblyProjects.id, projects.id))
        .leftJoin(fabProjects, eq(fabProjects.id, projects.id))
        .leftJoin(boxbuildProjects, eq(boxbuildProjects.id, projects.id))
        .where(scope),
    ]);
    return { rows, total };
  },

  /**
   * Whether an org may open a project through the admin console, and on what footing.
   *
   * Returns the project's KIND and its OWNER, which the caller needs for a reason worth saying
   * out loud: access is decided by the admin's org, but the detail must be fetched with the
   * OWNING org — `DetailFetcher` takes the owner's id, and on a shared project those are two
   * different organizations. Resolving both here keeps that pairing in one place.
   *
   * It also returns THIS org's share of the project when there is one, because the share is what
   * the console has to say about a project it does not own: who sent it, when, and where our
   * quote stands. Those facts live on `rfq_recipients` and nowhere else — the project payload
   * carries none of them — so a screen without them can only leave the relationship blank.
   *
   * `undefined` means no reach, and the caller 404s rather than 403s: an admin of one org has no
   * business learning whether a project id exists somewhere else.
   */
  findAdminProjectAccess: async (
    orgId: string,
    projectId: string,
  ): Promise<
    | {
        type: ProjectType;
        ownerOrgId: string;
        ownerOrgName: string;
        source: 'owned' | 'shared';
        share: { recipientId: string; status: RfqRecipientStatus; sharedAt: Date } | null;
      }
    | undefined
  > => {
    const isOwned = sql`${projects.orgId} = ${orgId}`;
    const rows = await db.orm
      .select({
        type: projects.type,
        ownerOrgId: projects.orgId,
        ownerOrgName: organizations.name,
        source: sql<
          'owned' | 'shared'
        >`CASE WHEN ${isOwned} THEN 'owned' ELSE 'shared' END`,
        recipientId: rfqRecipients.id,
        shareStatus: rfqRecipients.status,
        sharedAt: rfqRecipients.createdAt,
      })
      .from(projects)
      .innerJoin(organizations, eq(organizations.id, projects.orgId))
      // Left, and it cannot multiply the row: `uq_rfq_recipients_project_vendor` allows one
      // share per (project, vendor), so matching on both columns matches at most once. That is
      // also why this replaces the EXISTS the predicate below used to carry — the join already
      // answers "is it shared with us", and asking twice invites the two to disagree.
      .leftJoin(
        rfqRecipients,
        and(
          eq(rfqRecipients.projectId, projects.id),
          eq(rfqRecipients.vendorOrgId, orgId),
        ),
      )
      .where(
        and(
          eq(projects.id, projectId),
          sql`(${isOwned} OR ${rfqRecipients.id} IS NOT NULL)`,
        ),
      )
      .limit(1);

    const row = rows[0];
    if (!row) return undefined;

    const { recipientId, shareStatus, sharedAt, ...access } = row;
    return {
      ...access,
      // Present only when this org is a recipient. An owned project has no share of its own —
      // its recipients are other organizations — so the three columns arrive null together.
      share:
        recipientId && shareStatus && sharedAt
          ? { recipientId, status: shareStatus, sharedAt }
          : null,
    };
  },

  /**
   * Every project an org ADMINISTERS: the ones it owns, plus the ones shared with it for
   * quoting, in one page.
   *
   * The admin console's only project query. It exists because the two halves live on opposite
   * sides of the tenancy line — `projects.org_id` for ours, `rfq_recipients.vendor_org_id` for
   * theirs — and the console has to show them interleaved, newest first. Asking the customer and
   * vendor trees for a page each and merging them in the client cannot produce an honest pager:
   * there is no offset that means the same thing to both.
   *
   * `source` is computed from the same predicate that selects the row, so it can never disagree
   * with why the row is here.
   *
   * A shared project is matched through EXISTS rather than a join: a project may be shared with
   * several vendors, and a join would return it once per recipient.
   */
  listForAdmin: async (
    orgId: string,
    opts: {
      search?: string;
      source?: 'owned' | 'shared';
      // The org that OWNS the project. Combined with `source: shared` this is one customer's
      // projects, paged, rather than a window of every share filtered down in the client.
      ownerOrgId?: string;
      type?: ProjectType;
      sortBy?: 'created' | 'type' | 'name';
      sort: 'asc' | 'desc';
      limit: number;
      offset: number;
    },
  ): Promise<AdminProjectPage> => {
    const dir = opts.sort === 'asc' ? asc : desc;
    /*
     * One coalesce per display field, across the detail tables this build knows.
     *
     * The final fallback is not defensive padding: a project's kind can exist in the database
     * before this build has the table for it — a service shipped on another branch, mid-deploy —
     * and an admin list that answered NULL for those rows would drop real projects out of a
     * count it also reports. Better a row that admits it cannot name itself than a hole.
     */
    const name = sql<string>`coalesce(${sourcingProjects.name}, ${assemblyProjects.name}, ${fabProjects.name}, ${boxbuildProjects.projectName}, 'Untitled project')`;
    const description = sql<
      string | null
    >`coalesce(${sourcingProjects.description}, ${assemblyProjects.description}, ${fabProjects.description}, ${boxbuildProjects.description})`;

    /*
     * The two tabs, by whose org the project is in.
     *
     *   Our projects  everything in this org: the ones we made by hand, and the copies the
     *                 backend makes of a customer's RFQ so we can source it (each linked back to
     *                 the customer project it came from)
     *   RFQ           another org's project shared with us for quoting
     *
     * Ownership is the org, not the creator: a project an admin starts for a customer is the
     * customer's, and reaches us as an RFQ like any other — the Created By column is what says one
     * of us made it.
     */
    const isInOrg = sql`${projects.orgId} = ${orgId}`;
    const isShared = sql`EXISTS (
      SELECT 1 FROM ${rfqRecipients}
      WHERE ${rfqRecipients.projectId} = ${projects.id}
        AND ${rfqRecipients.vendorOrgId} = ${orgId}
    )`;
    const isRfq = sql`(${isShared} AND NOT ${isInOrg})`;

    // A copy names the customer project it was made from; an RFQ names the copy we made of it.
    const originProjectId = sql<string | null>`(
      SELECT ${projectLinks.originProjectId} FROM ${projectLinks}
      WHERE ${projectLinks.copyProjectId} = ${projects.id}
        AND ${projectLinks.copyOrgId} = ${orgId}
      LIMIT 1
    )`;
    const originOrgName = sql<string | null>`(
      SELECT origin_org.name FROM ${projectLinks}
      JOIN ${organizations} origin_org ON origin_org.id = ${projectLinks.originOrgId}
      WHERE ${projectLinks.copyProjectId} = ${projects.id}
        AND ${projectLinks.copyOrgId} = ${orgId}
      LIMIT 1
    )`;
    const copyProjectId = sql<string | null>`(
      SELECT ${projectLinks.copyProjectId} FROM ${projectLinks}
      WHERE ${projectLinks.originProjectId} = ${projects.id}
        AND ${projectLinks.copyOrgId} = ${orgId}
      LIMIT 1
    )`;
    const relation = sql<'own' | 'copy' | 'rfq'>`CASE
      WHEN NOT ${isInOrg} THEN 'rfq'
      WHEN ${originProjectId} IS NOT NULL THEN 'copy'
      ELSE 'own'
    END`;

    const reach =
      opts.source === 'owned'
        ? isInOrg
        : opts.source === 'shared'
          ? isRfq
          : sql`(${isInOrg} OR ${isRfq})`;

    const scope = and(
      reach,
      // Still inside `reach`: naming an owner cannot surface a project this org has no stake in.
      opts.ownerOrgId ? eq(projects.orgId, opts.ownerOrgId) : undefined,
      opts.type ? eq(projects.type, opts.type) : undefined,
      opts.search
        ? sql`(${name} ILIKE ${likePattern(opts.search)} OR ${description} ILIKE ${likePattern(opts.search)} OR cast(${projects.id} as text) ILIKE ${likePattern(opts.search)} OR cast(${copyProjectId} as text) ILIKE ${likePattern(opts.search)} OR cast(${originProjectId} as text) ILIKE ${likePattern(opts.search)})`
        : undefined,
    );

    const [rows, [totals]] = await Promise.all([
      db.orm
        .select({
          id: projects.id,
          orgId: projects.orgId,
          type: projects.type,
          name,
          description,
          createdAt: projects.createdAt,
          updatedAt: projects.updatedAt,
          ownerOrgName: organizations.name,
          createdByName: creatorUser.fullName,
          source: sql<
            'owned' | 'shared'
          >`CASE WHEN ${isInOrg} THEN 'owned' ELSE 'shared' END`,
          relation,
          copyProjectId,
          originProjectId,
          originOrgName,
        })
        .from(projects)
        .innerJoin(organizations, eq(organizations.id, projects.orgId))
        // The creator's name via membership -> user; left joins, since a copy has no creator and
        // a membership can be gone. Aliased so they cannot be read as the EXISTS checks above.
        .leftJoin(
          creatorMembership,
          eq(creatorMembership.id, projects.createdByMembershipId),
        )
        .leftJoin(creatorUser, eq(creatorUser.id, creatorMembership.userId))
        .leftJoin(sourcingProjects, eq(sourcingProjects.id, projects.id))
        .leftJoin(assemblyProjects, eq(assemblyProjects.id, projects.id))
        .leftJoin(fabProjects, eq(fabProjects.id, projects.id))
        .leftJoin(boxbuildProjects, eq(boxbuildProjects.id, projects.id))
        .where(scope)
        /*
         * Ordered in SQL, not in the client.
         *
         * The table's header arrows used to re-sort whatever page was on screen, which under
         * server paging sorts twenty rows out of two hundred and looks like it sorted the lot.
         * The column is asked for here instead, and `projects.id` is always the final key so the
         * order is TOTAL — without it, rows that tie on name or type can swap between pages and
         * the same project appears twice while another never shows.
         */
        .orderBy(
          opts.sortBy === 'type'
            ? dir(projects.type)
            : opts.sortBy === 'name'
              ? dir(name)
              : dir(projects.createdAt),
          dir(projects.id),
        )
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(projects)
        .leftJoin(sourcingProjects, eq(sourcingProjects.id, projects.id))
        .leftJoin(assemblyProjects, eq(assemblyProjects.id, projects.id))
        .leftJoin(fabProjects, eq(fabProjects.id, projects.id))
        .leftJoin(boxbuildProjects, eq(boxbuildProjects.id, projects.id))
        .where(scope),
    ]);
    return { rows, total: totals.total };
  },
});

export type ProjectsRepository = ReturnType<typeof createProjectsRepository>;
