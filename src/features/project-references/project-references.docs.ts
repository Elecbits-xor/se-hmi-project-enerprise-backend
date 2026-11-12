import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  createProjectReferenceSchema,
  projectReferenceListSchema,
} from './project-references.schema.js';

const params = z.object({
  orgId: z.string().uuid(),
  projectId: z.string().uuid(),
});

/**
 * OpenAPI registration for project references (docs/43).
 *
 * Note the tag: **Projects**, not a tag of its own. A reference is a property of a project from
 * the reader's point of view, and a one-endpoint tag in the sidebar helps nobody find it.
 */
export const registerProjectReferenceDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/projects/{projectId}/references',
    tags: ['Projects'],
    summary: 'Projects linked to this one',
    description:
      'Every project the caller has linked to this one, **from both ends**.\n\n' +
      'A reference is stored once, as a statement that one project relates to another, and read ' +
      'from whichever end is open. `relation` says which end the reader is on: `references` ' +
      'means this project made the link and names the other, `referenced_by` means the other ' +
      'project made it and names this one. It is derived per request, not stored.\n\n' +
      '`project` is always the OTHER end — the reader already knows which project they opened.\n\n' +
      'Both ends always belong to the caller: a reference is a customer relating two of their ' +
      'own projects, and there is no cross-org case. Two projects can be linked **once** — the ' +
      'reverse is the same statement, not a second one.\n\n' +
      'Not paginated. A project carries a handful of these, and a second round trip to say so ' +
      'would cost more than it saves.',
    security: [{ bearerAuth: [] }],
    request: { params },
    responses: {
      200: jsonResponse('The projects linked to this one', projectReferenceListSchema),
      400: errorResponse('Invalid organization or project id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of the org'),
      404: errorResponse('Project not found, or not owned by this org'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/projects/{projectId}/references',
    tags: ['Projects'],
    summary: 'Link this project to another the caller owns',
    description:
      "Records that two of the caller's own projects belong together — a box build, say, and " +
      'the long-lead parts bought separately for it.\n\n' +
      '**A bookmark, not a copy.** Nothing is duplicated, nothing is priced, and nothing is ' +
      'forwarded anywhere. It is private to the org that made it.\n\n' +
      'Any project may be linked to any other of the same org, of any kind — a sourcing project ' +
      'may point at a box build. What a customer relates to what is their business; the rules ' +
      'here are about access, not about taxonomy.\n\n' +
      'Refusals:\n\n' +
      '- `400 PROJECT_REFERENCE_SELF` — a project cannot be linked to itself.\n' +
      "- `404 PROJECT_NOT_FOUND` — the project in the path is not this org's.\n" +
      '- `404 PROJECT_REFERENCE_TARGET_NOT_FOUND` — the project being linked to is not this ' +
      "org's. A 404 rather than a 403 on purpose: a 403 would confirm that someone else's " +
      'project exists at that id.\n' +
      '- `409 PROJECT_REFERENCE_EXISTS` — these two are already linked, **in either ' +
      'direction**. `details.referenceId` names the link that already exists, so a client can ' +
      'point at it instead of reporting a failure.',
    security: [{ bearerAuth: [] }],
    request: { params, body: jsonBody(createProjectReferenceSchema) },
    responses: {
      201: jsonResponse(
        'The link that was created',
        z.object({ id: z.string().uuid() }).openapi('ProjectReferenceCreated'),
      ),
      400: errorResponse('Invalid request, or a project linked to itself'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of the org'),
      404: errorResponse('Either project was not found, or is not owned by this org'),
      409: errorResponse('These projects are already linked'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/customer/orgs/{orgId}/projects/{projectId}/references/{referenceId}',
    tags: ['Projects'],
    summary: 'Remove a link',
    description:
      'Deletes the link outright — there is no cancelled state. A reference carries nothing, so ' +
      'there is nothing to keep a record of.\n\n' +
      'Removing it from either end removes the relationship: it is stored once, whichever ' +
      'project it was created from.\n\n' +
      "Scoped to the caller's org, so a link belonging to another org cannot be deleted by " +
      'guessing its id — that answers `404`, the same as an id that never existed.',
    security: [{ bearerAuth: [] }],
    request: {
      params: params.extend({ referenceId: z.string().uuid() }),
    },
    responses: {
      204: { description: 'The link was removed' },
      400: errorResponse('Invalid organization, project, or link id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of the org'),
      404: errorResponse('Link not found'),
      default: errorResponse('Unexpected error'),
    },
  });
};
