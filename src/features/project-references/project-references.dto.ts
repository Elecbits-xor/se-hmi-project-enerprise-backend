import type {
  ProjectReferenceRow,
  ProjectSummary,
} from './project-references.repository.js';
import type { ProjectReferenceDto } from './project-references.schema.js';

/**
 * Row → DTO. Pure: no awaits, no repo, no logger (CLAUDE.md §3).
 *
 * The one piece of thinking here is `relation`. The table stores a relationship once, as
 * `project_id → referenced_project_id`, and the tab reads it from whichever end is open — so the
 * same row is `references` on the project that made it and `referenced_by` on the project it
 * names. Which one depends entirely on whose tab is being rendered, which is why `viewedFrom` is
 * a parameter rather than something the row could answer for itself.
 */
export const toProjectReference = (
  row: ProjectReferenceRow,
  viewedFrom: string,
  summaries: Map<string, ProjectSummary>,
): ProjectReferenceDto | null => {
  const isOwner = row.projectId === viewedFrom;
  const otherId = isOwner ? row.referencedProjectId : row.projectId;
  const other = summaries.get(otherId);

  /*
   * A row whose other end could not be resolved is DROPPED rather than returned with a
   * placeholder name.
   *
   * It should be unreachable: both ends carry a composite foreign key to `projects`, and
   * projects are never deleted. If it ever happens, the honest answer is to show one fewer row
   * rather than a reference to "Unknown project" that the reader cannot act on or remove.
   * Returning null keeps that decision here, where the shape is known, instead of inventing a
   * name three layers up.
   */
  if (!other) return null;

  return {
    id: row.id,
    relation: isOwner ? 'references' : 'referenced_by',
    project: { id: other.id, name: other.name, type: other.type },
    note: row.note,
    createdAt: row.createdAt.toISOString(),
  };
};
