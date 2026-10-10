import {
  BOM_TYPES,
  BOX_BUILD_DASHBOARD_PHASES,
  PROJECT_TYPES,
  RFQ_RECIPIENT_STATUSES,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import { assemblyProjectSchema } from '../assembly/assembly.schema.js';
import { boxbuildProjectSchema } from '../boxbuild/boxbuild.schema.js';
import { projectSchema as sourcingProjectSchema } from '../sourcing/sourcing.schema.js';
import { fabProjectSchema } from '../fab/fab.schema.js';

/**
 * Cross-type projects listing. A project's TYPE is implied by its source table
 * (sourcing_projects today), so this feature returns a summary tagged with that type. The
 * summary is a DISCRIMINATED UNION on `type`: each kind can surface its own fields
 * while sharing a common base, and the client switches on one field. The full,
 * type-specific detail still comes from the type's own get endpoint. Add a project
 * type by adding: its value to PROJECT_TYPES, a variant below, a source (repo query +
 * DTO), and a registry entry in projects.source.ts.
 */

/**
 * Query params for the projects list. `type` selects ONE kind; OMIT it to list projects
 * of every kind, merged and paged together (newest first by default). `search` is a
 * case-insensitive substring match over the project id and each type's text fields
 * (name/description);
 * `sort` orders by `created_at` (`desc` = most recent first, the default); `limit`/`offset`
 * page the result. Values arrive as strings, so numbers are coerced and bounded — a sane
 * default page and a hard ceiling so a caller can't ask for everything at once. An empty
 * `search` (e.g. `?search=`) trims to '' and is treated as no filter.
 */
export const listProjectsQuerySchema = z.object({
  type: z.enum(PROJECT_TYPES).optional().openapi({
    description:
      'Filter to one kind. Omit to list every kind in one page: component_sourcing, pcb_assembly, pcb_fabrication, boxbuild.',
  }),
  search: z.string().trim().optional().openapi({
    description:
      'Case-insensitive substring of the project name, description, or id. A pasted id or a prefix of it matches.',
  }),
  sort: z.enum(['asc', 'desc']).default('desc'),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export type ListProjectsQuery = z.infer<typeof listProjectsQuerySchema>;

/*
 * The admin console's project list.
 *
 * `source` is both a filter and a field: an admin can narrow to one side, and every row says
 * which side it came from. Same paging and search as the customer list — name, description,
 * or id — it is the same table on screen, so it had better page the same way.
 */
export const listAdminProjectsQuerySchema = z.object({
  type: z.enum(PROJECT_TYPES).optional().openapi({
    description: 'Filter to one kind. Omit to list every kind in one page.',
  }),
  source: z.enum(['owned', 'shared']).optional().openapi({
    description:
      'Narrow to projects this org owns, or to projects shared with it for quoting. Omit for both.',
  }),
  ownerOrgId: z.string().uuid().optional().openapi({
    description:
      'Narrow to projects owned by this organization. With source=shared, that is one customer’s projects sent here to be quoted. It never widens the list: a project this org cannot already see stays hidden.',
  }),
  search: z.string().trim().optional().openapi({
    description:
      'Case-insensitive substring of the project name, description, or id. A pasted id or a prefix of it matches.',
  }),
  sortBy: z.enum(['created', 'type', 'name']).default('created').openapi({
    description:
      'Which column orders the whole set. The list is server-paged, so this has to be asked for rather than applied to a page.',
  }),
  sort: z.enum(['asc', 'desc']).default('desc'),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export type ListAdminProjectsQuery = z.infer<typeof listAdminProjectsQuerySchema>;

export const adminProjectSchema = z
  .object({
    id: z.string().uuid(),
    orgId: z.string().uuid(),
    type: z.enum(PROJECT_TYPES),
    name: z.string(),
    description: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
    /* The org that OWNS it: this org on an owned row, the sharing customer on a shared one. */
    ownerOrgName: z.string(),
    /* Who created it. Null for a project the platform made itself (an automatic copy) and for one
       whose creator's membership is gone. */
    createdByName: z.string().nullable(),
    relation: z.enum(['own', 'copy', 'rfq']).openapi({
      description:
        'own = made in this org by hand. copy = in this org, the copy made of another ' +
        "org's RFQ (see originProjectId). rfq = another org's project shared with this org.",
    }),
    // On an RFQ row: the copy this org made of it, if any.
    copyProjectId: z.string().uuid().nullable(),
    // On a copy row: the customer project it was made from, and that project's org.
    originProjectId: z.string().uuid().nullable(),
    originOrgName: z.string().nullable(),
    source: z.enum(['owned', 'shared']).openapi({
      description:
        'owned = the project is in this organization (made here, or copied here). ' +
        "shared = another organization's project, shared with this one for quoting.",
    }),
  })
  .openapi('AdminProject');

export const adminProjectListSchema = z
  .object({
    projects: z.array(adminProjectSchema),
    pagination: z.object({
      total: z.number().int(),
      limit: z.number().int(),
      offset: z.number().int(),
    }),
  })
  .openapi('AdminProjectList');

/**
 * Fields every project summary shares, whatever its type. A per-type variant spreads
 * this, pins its own `type` literal, and adds whatever type-specific fields it lists.
 */
const projectSummaryBase = {
  id: z.string().uuid(),
  orgId: z.string().uuid(),
  name: z.string(),
  description: z.string().nullable(),
  // The member who created the project, as { id, name }; null once that membership is removed.
  createdByMembership: z
    .object({ id: z.string().uuid(), name: z.string().nullable() })
    .nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  /**
   * The project this one was copied FROM, for the org that made the copy. Null for an
   * ordinary project, and null for every org but the copy's owner.
   *
   * The platform vendor copies a customer's project into one of its own and buys against it
   * (note 38). The copy is an ordinary project, so without this it cannot be told apart from
   * work the org started itself — they even inherit the customer's project name.
   *
   * ⚠️ This and `originOrg` are on the LIST, which is org-scoped, and NEITHER may be added to
   * `projectDetailSchema`. The vendor RFQ view reuses the customer's project detail, so a field
   * there would reach the sub-vendor the copy exists to keep the customer away from
   * (note 38 §3.5). `originOrg.name` is now the field that would hurt most — it names the
   * customer outright, where the project name only hints.
   */
  originProjectId: z.string().uuid().nullable(),

  /**
   * The org that owns that project — the customer this copy was made for. Null on exactly the
   * same terms as `originProjectId`: same join, same org scoping, so a name can never appear
   * without the link it belongs to.
   *
   * The name is here because the alternative was worse. Without it the copy list shows the
   * customer's inherited project name beside an opaque uuid, and the UI has to resolve that id
   * through the vendor RFQ list to label the row — spreading the same information across more
   * call paths with less control over where it lands. It reveals nothing new to the reader
   * either: only the copy's owner sees this, and they received the RFQ that caused the copy.
   *
   * See the warning above before putting it anywhere else.
   */
  originOrg: z.object({ id: z.string().uuid(), name: z.string() }).nullable(),

  /**
   * Who created the ORIGIN project — the customer's member who started it — as { id, name }.
   * Null unless this row is a copy, on exactly the same terms as `originOrg` (same link, same
   * org scoping); the name is null if that member never set one.
   *
   * Why it is needed: `createdByMembership` on a copy is whoever made the COPY, which is usually
   * nobody — the copy is made automatically the moment the customer creates the project. The
   * question the copy's owner actually asks is who at the customer started it.
   *
   * Same rule as `originOrg`: LIST only. It names a person at another company, and the project
   * DETAIL reaches the vendor RFQ view.
   */
  originCreatedByMembership: z
    .object({ id: z.string().uuid(), name: z.string().nullable() })
    .nullable(),
};

/**
 * The `component_sourcing` summary variant — the base today. Add sourcing-specific list
 * fields here as they're needed; other types get their own variant like this.
 */
export const sourcingSummarySchema = z
  .object({
    ...projectSummaryBase,
    type: z.literal('component_sourcing'),
    /**
     * Which kind of BOM this project holds: `electrical`, `mechanical` or `other`. On this
     * variant only — no other project kind has one — so a client narrowing on `type` gets it
     * without a second call.
     *
     * Every project that predates the field reads `electrical`, which is what they all were.
     */
    bomType: z.enum(BOM_TYPES),
  })
  .openapi('ComponentSourcingProjectSummary');

/**
 * The `pcb_assembly` summary variant — the base today. Board quantity is not here:
 * it lives inside the assembly_configuration jsonb, so listing it would mean a
 * jsonb extraction per row. Add it (and the extraction) if the dashboard needs it.
 */
export const pcbAssemblySummarySchema = z
  .object({
    ...projectSummaryBase,
    type: z.literal('pcb_assembly'),
  })
  .openapi('PcbAssemblyProjectSummary');

/**
 * The `pcb_fabrication` variant — the base fields only, like the two above.
 *
 * `base_material` and `pcb_quantity` ARE real columns here (unlike assembly's board
 * count, which is buried in jsonb), so a per-type list could surface them for free. They
 * are left out anyway: the cross-type `listAll` reaches fab_projects through a LEFT JOIN,
 * where both come back nullable, and a variant whose fields are present in one listing
 * and absent in another is worse for a client than a variant that never has them. Add
 * them to both paths together, or not at all.
 */
export const pcbFabricationSummarySchema = z
  .object({
    ...projectSummaryBase,
    type: z.literal('pcb_fabrication'),
  })
  .openapi('PcbFabricationProjectSummary');

export const boxBuildSummarySchema = z
  .object({
    ...projectSummaryBase,
    type: z.literal('boxbuild'),
    dashboardPhase: z.enum(BOX_BUILD_DASHBOARD_PHASES),
    isProductionLocked: z.boolean(),
  })
  .openapi('BoxBuildProjectSummary', {
    description:
      'Box Build row on GET /projects. `name` is boxbuild_projects.project_name; ' +
      '`dashboardPhase` is the same derived phase the project and its dashboard carry.',
  });

/**
 * A project summary in the list. A discriminated union on `type` — one member per
 * project kind, so a kind can carry its own shape without widening the others.
 */
export const projectSummarySchema = z
  .discriminatedUnion('type', [
    sourcingSummarySchema,
    pcbAssemblySummarySchema,
    pcbFabricationSummarySchema,
    boxBuildSummarySchema,
  ])
  .openapi('ProjectSummary');

/** A page of project summaries plus the paging envelope. */
export const projectListSchema = z
  .object({
    projects: z.array(projectSummarySchema),
    pagination: z.object({
      total: z.number().int(), // total matching the filter, across all pages
      limit: z.number().int(),
      offset: z.number().int(),
    }),
  })
  .openapi('ProjectList');

/**
 * A single project's FULL detail, tagged with its kind — the platform (god-mode) detail
 * response. A discriminated union on `type`, each member wrapping that kind's own detail
 * schema (the exact shape the customer per-kind GET returns), so the platform view can't
 * drift from the owner's and the client switches on one field. Add a kind by adding its
 * member here and its fetcher in projects.detail.ts.
 */
export const projectDetailSchema = z
  .discriminatedUnion('type', [
    z.object({
      type: z.literal('component_sourcing'),
      project: sourcingProjectSchema,
    }),
    z.object({
      type: z.literal('pcb_assembly'),
      project: assemblyProjectSchema,
    }),
    z.object({
      type: z.literal('pcb_fabrication'),
      project: fabProjectSchema,
    }),
    z.object({
      type: z.literal('boxbuild'),
      project: boxbuildProjectSchema,
    }),
  ])
  .openapi('ProjectDetail');

/*
 * One project, opened from the admin console.
 *
 * An ENVELOPE around the ordinary detail rather than a second shape of it, because the spec is
 * the same bytes whichever side you are on — the vendor's RFQ view already returns the owning
 * customer's own payload. What differs is the relationship, and that is what the envelope
 * carries: which side this org is on, and who owns the thing.
 *
 * So one screen renders both: the spec from `project`, and a relationship read off `share` —
 * the customer who sent it to us, when, and where our quote stands.
 */
export const adminProjectDetailSchema = z
  .object({
    source: z.enum(['owned', 'shared']).openapi({
      description:
        'owned = this organization created it, and may edit it. shared = another organization sent it in to be quoted, and it is read-only here.',
    }),
    ownerOrg: z.object({ id: z.string().uuid(), name: z.string() }).openapi({
      description:
        'The organization the project belongs to: this one when owned, the sender when shared.',
    }),
    /*
     * This org's own share, on a shared project. Beside the project rather than inside it: it is
     * a fact about the relationship, not about the specification — and it is the only place the
     * sender, the date and our quote's standing exist at all.
     *
     * Deliberately only OURS. A project shared with four vendors has four of these rows, and the
     * other three are the owner's private bid table; administering one's own organization is not
     * a reason to read them.
     */
    share: z
      .object({
        recipientId: z.string().uuid(),
        status: z.enum(RFQ_RECIPIENT_STATUSES),
        sharedAt: z.date(),
      })
      .nullable()
      .openapi({
        description:
          "This organization's RFQ share of the project, or null when the project is its own.",
      }),
    /*
     * This org's own copy of the project, if it has made one — the id of the copy, not of the
     * original. Beside `project` rather than inside it for the same reason `share` is: it is a
     * fact about the CALLER, which the kind's detail service knows nothing about.
     *
     * Null for every org but the platform vendor, which is the only one that may copy at all.
     * It is here because the console opens a shared project into the vendor's own screen, and
     * that screen's copy button reads this to tell "copy it" from "open the copy" — without it
     * the button would offer to copy a project that has already been copied.
     */
    copiedProjectId: z.string().uuid().nullable(),
    project: projectDetailSchema,
  })
  .openapi('AdminProjectDetail');
