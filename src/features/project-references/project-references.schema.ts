import { PROJECT_TYPES } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';

/**
 * Request + response schemas for project references (docs/43).
 *
 * A reference is one org's private note that two of its own projects belong together. It carries
 * no data across, and both ends always belong to the caller.
 */

/**
 * The optional "link this to one of my existing projects" field on a project CREATE payload.
 *
 * Defined once and imported by all four create schemas — sourcing, assembly, fab, box build —
 * so the field cannot drift into four slightly different shapes. Each of those endpoints is its
 * own schema and its own service; this is the only thing they share.
 */
export const referencedProjectIdField = z
  .string()
  .uuid()
  .optional()
  .describe(
    'Optional. Another project the caller owns, linked to the new one on creation.',
  );

/** Body of `POST .../references`. */
export const createProjectReferenceSchema = z
  .object({
    /** Another project the caller owns. Ownership is checked by the service AND by the composite
     *  foreign key, so a wrong id cannot be stored even if the check were skipped. */
    referencedProjectId: z.string().uuid(),
    /** The author's own "why these are related". Optional, and never shown to anyone else —
     *  the row is private to the org that made it. */
    note: z.string().trim().max(500).optional(),
  })
  .strict()
  .openapi('CreateProjectReference');

export type CreateProjectReferenceInput = z.infer<typeof createProjectReferenceSchema>;

/**
 * One row as the tab renders it.
 *
 * `project` is always **the other end**. The reader already knows which project they opened, so
 * echoing it back on every row would be noise.
 */
export const projectReferenceSchema = z
  .object({
    id: z.string().uuid(),

    /**
     * Which end of the relationship the reader is standing on.
     *
     * `references` — this project made the link and names the other.
     * `referenced_by` — the other project made it and names this one.
     *
     * Named for the table's own verb rather than a direction, because nothing travels: a
     * reference is a statement, and the only question is who made it. `incoming`/`outgoing`
     * borrows a mail metaphor that has to be translated before it means anything, and
     * `source`/`target` is worse — both ends are a source and a target depending on where you
     * stand.
     *
     * Derived, not stored: one row, read from both ends (docs/43 §4).
     */
    relation: z.enum(['references', 'referenced_by']),

    /** The project at the other end. */
    project: z.object({
      id: z.string().uuid(),
      name: z.string(),
      type: z.enum(PROJECT_TYPES),
    }),

    note: z.string().nullable(),
    createdAt: z.string().datetime(),
  })
  .openapi('ProjectReference');

export type ProjectReferenceDto = z.infer<typeof projectReferenceSchema>;

/** `GET .../references`. A list, not a page: a project has a handful of these, and paginating
 *  a tab nobody scrolls would cost a second round trip to say so. */
export const projectReferenceListSchema = z
  .object({ items: z.array(projectReferenceSchema) })
  .openapi('ProjectReferenceList');

export type ProjectReferenceListDto = z.infer<typeof projectReferenceListSchema>;
