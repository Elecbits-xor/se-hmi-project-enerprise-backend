import type { z } from 'zod';
import type {
  adminProjectDetailSchema,
  adminProjectSchema,
  adminProjectListSchema,
  boxBuildSummarySchema,
  sourcingSummarySchema,
  pcbAssemblySummarySchema,
  projectDetailSchema,
  pcbFabricationSummarySchema,
  projectListSchema,
  projectSummarySchema,
} from './projects.schema.js';

/**
 * Projects domain types — inferred from the Zod schemas so the type, runtime shape,
 * and OpenAPI docs share one definition.
 */
/** The list item — a discriminated union over every project type's variant. */
export type ProjectSummary = z.infer<typeof projectSummarySchema>;
/** The `component_sourcing` variant of the summary. */
export type SourcingSummary = z.infer<typeof sourcingSummarySchema>;
/** The `pcb_assembly` variant of the summary. */
export type PcbAssemblySummary = z.infer<typeof pcbAssemblySummarySchema>;
/** The `pcb_fabrication` variant of the summary. */
export type PcbFabricationSummary = z.infer<typeof pcbFabricationSummarySchema>;
/** The `boxbuild` variant of the summary. */
export type BoxBuildSummary = z.infer<typeof boxBuildSummarySchema>;
export type ProjectList = z.infer<typeof projectListSchema>;
/** One project's full, kind-tagged detail (the platform detail response). */
export type ProjectDetail = z.infer<typeof projectDetailSchema>;

/** Paging + search window for a source query. `search` is a substring the source
 *  matches against its own text fields; empty/omitted means no filter. `sort` orders by
 *  `created_at` — the same direction every source uses, so a cross-type merge stays sorted. */
export interface ProjectPageOpts {
  search?: string;
  sort: 'asc' | 'desc';
  limit: number;
  offset: number;
}

/** One page of one type's projects, already mapped to that type's summary variant. */
export interface ProjectSourcePage<S extends ProjectSummary = ProjectSummary> {
  projects: S[];
  total: number;
}

/**
 * The strategy for ONE project type: how to page that type's own table into ITS
 * summary variant `S`. Each type implements this (query in its repo, mapping in its
 * DTO) and registers it in projects.source.ts; the list service resolves the strategy
 * by type and never needs to know the per-type shape.
 */
export interface ProjectSource<S extends ProjectSummary = ProjectSummary> {
  list(orgId: string, opts: ProjectPageOpts): Promise<ProjectSourcePage<S>>;
}

/** The admin console's list, inferred from its schema so the two cannot drift. */
export type AdminProject = z.infer<typeof adminProjectSchema>;
export type AdminProjectList = z.infer<typeof adminProjectListSchema>;
export type AdminProjectDetail = z.infer<typeof adminProjectDetailSchema>;
