import {
  BOM_TYPES,
  BOX_BUILD_DASHBOARD_PHASES,
  PROJECT_TYPES,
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

/**
 * Fields every project summary shares, whatever its type. A per-type variant spreads
 * this, pins its own `type` literal, and adds whatever type-specific fields it lists.
 */
const projectSummaryBase = {
  id: z.string().uuid(),
  // The org the project belongs to — the caller's own, on this list.
  org: z.object({ id: z.string().uuid(), name: z.string() }),
  name: z.string(),
  description: z.string().nullable(),
  // The member who created the project, as { id, name }; null once that membership is removed.
  createdByMembership: z
    .object({ id: z.string().uuid(), name: z.string().nullable() })
    .nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  /**
   * Where this project was copied FROM, for the org that made the copy. Null for an ordinary
   * project, and null for every org but the copy's owner.
   *
   * The platform vendor copies a customer's project into one of its own and buys against it
   * (note 38). The copy is an ordinary project, so without this it cannot be told apart from
   * work the org started itself — they even inherit the customer's project name.
   *
   *   projectId            the customer project it was copied from
   *   org                  the org that owns that project — the customer this copy was made for.
   *                        Named here so the list can label the row without resolving the id
   *                        through the vendor RFQ list; only the copy's owner sees it, and they
   *                        received the RFQ that caused the copy
   *   createdByMembership  who at the customer started the origin project. The copy's own
   *                        `createdByMembership` is whoever made the copy, which is usually
   *                        nobody: the copy is made automatically
   *
   * ⚠️ This is on the LIST, which is org-scoped, and must NOT be added to `projectDetailSchema`.
   * The vendor RFQ view reuses the customer's project detail, so a field there would reach the
   * sub-vendor the copy exists to keep the customer away from (note 38 §3.5). `org.name` is the
   * field that would hurt most — it names the customer outright, where the project name only
   * hints.
   */
  origin: z
    .object({
      projectId: z.string().uuid(),
      org: z.object({ id: z.string().uuid(), name: z.string() }),
      createdByMembership: z
        .object({ id: z.string().uuid(), name: z.string().nullable() })
        .nullable(),
    })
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
