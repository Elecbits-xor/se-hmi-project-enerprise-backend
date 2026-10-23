import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  answerRequirementQuerySchema,
  requirementQueryAnswerResultSchema,
  requirementQueryListSchema,
  requirementQuerySchema,
  slotNoteSchema,
} from './boxbuild.queries.schema.js';

const BASE = '/customer/orgs/{orgId}/boxbuild/projects/{projectId}';

const projectParams = { orgId: z.string().uuid(), projectId: z.string().uuid() };

const QUERIES_NOTE =
  'Requirement queries are the gap questions Elecbits raises after reviewing the requirement ' +
  'files ("PCB material?", "MPNs missing for J14"), plus the notes the customer leaves on a ' +
  'checklist file slot instead of a file (`kind: slot_note`). A question moves open → answered ' +
  "(the customer's reply) → resolved (Elecbits accepts it); Elecbits may reopen or withdraw it. " +
  'An open BLOCKING question refuses the requirement submit (409 BOXBUILD_QUERIES_OPEN).';

/** Swagger for requirement queries, customer side. */
export const registerBoxBuildQueriesDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: `${BASE}/queries`,
    tags: ['Box Build'],
    summary: "Elecbits' questions and the customer's slot notes on a box build",
    description:
      `${QUERIES_NOTE} Withdrawn questions are left out. Ordered questions first, then slot ` +
      "notes; within each by Elecbits' `sortOrder`, then age.",
    security: [{ bearerAuth: [] }],
    request: { params: z.object(projectParams) },
    responses: {
      200: jsonResponse(
        'Every question and slot note on the project',
        requirementQueryListSchema,
      ),
      400: errorResponse('Invalid project id'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Project not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${BASE}/queries/{queryId}/answer`,
    tags: ['Box Build'],
    summary: 'Answer one of Elecbits’ questions (text, files, or both)',
    description:
      `${QUERIES_NOTE} Text OR at least one file is required, whatever the question's ` +
      '`responseKind` says. Re-answering an answered question REPLACES the answer (the earlier ' +
      'one is kept in the history). Files are references from POST ' +
      '/customer/orgs/{orgId}/uploads/boxbuild-attachment; each must be this organization’s own ' +
      'document (400 BOXBUILD_FILE_NOT_FOUND) and is self-shared onto the project, so it shows in ' +
      "the project's file room. When the question names a `section` + `targetPath`, the section " +
      'is saved and the project is still a DRAFT, the files are ALSO appended to that slot of the ' +
      'section (deduped, through the same schema, ownership check and version bump as a form ' +
      'save, in the same transaction) and `mappedToSection` is true. Otherwise — no slot, section ' +
      'not saved yet, submitted or in production, or a single-file slot sent several files — it ' +
      'is false and the files live on the answer only.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ ...projectParams, queryId: z.string().uuid() }),
      body: jsonBody(answerRequirementQuerySchema),
    },
    responses: {
      200: jsonResponse(
        'The answered question, and whether its files reached the section',
        requirementQueryAnswerResultSchema,
      ),
      400: errorResponse(
        "Neither text nor files, invalid ids, or a file that is not this organization's " +
          '(BOXBUILD_FILE_NOT_FOUND, with details.missing)',
      ),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Project or question not found (a slot note id is a 404 here)'),
      409: errorResponse('The question is resolved or withdrawn (BOXBUILD_QUERY_CLOSED)'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'put',
    path: `${BASE}/slot-notes`,
    tags: ['Box Build'],
    summary: 'Leave a note on a checklist file slot instead of a file (upsert)',
    description:
      'One note per (section, boardIndex, slotKey): a second PUT for the same slot replaces it. ' +
      'The note is stored as a requirement query of kind `slot_note`, status `answered`, for Elecbits ' +
      'to resolve or reopen — and a changed note goes back to `answered` whatever was decided ' +
      'about the old one. `boardIndex` follows the section scope: null for a project-level ' +
      'section, 1..boardsCount for a per-board one (firmware: a selected board). Draft only ' +
      '(409 BOXBUILD_SECTION_FROZEN once submitted).',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object(projectParams),
      body: jsonBody(slotNoteSchema),
    },
    responses: {
      200: jsonResponse('The saved note', requirementQuerySchema),
      400: errorResponse(
        'Body failed validation, or boardIndex does not fit the section',
      ),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Project not found'),
      409: errorResponse(
        'Requirements are submitted (BOXBUILD_SECTION_FROZEN), production has started ' +
          '(BOXBUILD_IN_PRODUCTION), the stage is not one a sourcing project opened ' +
          '(BOXBUILD_SECTION_NOT_SOURCED), the board is not selected for firmware, or the ' +
          'project holds too many queries (BOXBUILD_QUERY_LIMIT)',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: `${BASE}/slot-notes/{queryId}`,
    tags: ['Box Build'],
    summary: 'Remove a slot note',
    description:
      "Deletes one of the customer's own slot notes; the history keeps a record of it. A " +
      'question id is a 404 here. Draft only (409 BOXBUILD_SECTION_FROZEN once submitted).',
    security: [{ bearerAuth: [] }],
    request: { params: z.object({ ...projectParams, queryId: z.string().uuid() }) },
    responses: {
      204: { description: 'Removed' },
      400: errorResponse('Invalid project or query id'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Project or slot note not found'),
      409: errorResponse(
        'Requirements are submitted (BOXBUILD_SECTION_FROZEN), or production has started (BOXBUILD_IN_PRODUCTION)',
      ),
      default: errorResponse('Unexpected error'),
    },
  });
};
