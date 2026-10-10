import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  adminProjectDetailSchema,
  adminProjectListSchema,
  listAdminProjectsQuerySchema,
  listProjectsQuerySchema,
  projectDetailSchema,
  projectListSchema,
} from './projects.schema.js';

/** OpenAPI registration for the projects routes. */
export const registerProjectsDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/projects',
    tags: ['Projects'],
    summary: "List the org's projects (filter by type, paged)",
    description:
      'Paged, newest first. Omit `type` to merge every kind — including Box Build (`boxbuild`) — into one page. Pass `type=boxbuild` for Box Build only. Each item is a summary discriminated on `type`.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid() }),
      query: listProjectsQuerySchema,
    },
    responses: {
      200: jsonResponse('A page of projects', projectListSchema),
      400: errorResponse('Invalid organization id or query parameters'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of the org'),
      default: errorResponse('Unexpected error'),
    },
  });

  /*
   * The ADMIN console's list. Not a variant of the two below: it answers for both sides of one
   * org at once, which neither of them can — the customer tree knows only what the org owns and
   * the vendor tree only what was shared with it.
   */
  registry.registerPath({
    method: 'get',
    path: '/admin/orgs/{orgId}/projects',
    tags: ['Projects'],
    summary: 'List everything an org has a stake in: owned and shared, in one page',
    description:
      'Paged. `sortBy` orders the whole set, not a page — `created` (default), `type` or `name`, with `sort` for direction. Every row carries `source`: `owned` when this org created it, `shared` when another org shared it for quoting. Filter to one side with `?source`, to one owner with `?ownerOrgId`, or narrow by `?type` and `?search` as on the customer list (name, description, or project id). `ownerOrgId` does not widen reach. Authorized by belonging to the org on any face, with the admin portal switched on for it.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid() }),
      query: listAdminProjectsQuerySchema,
    },
    responses: {
      200: jsonResponse('A page of projects', adminProjectListSchema),
      400: errorResponse('Invalid organization id or query parameters'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('No admin access to this organization'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/admin/orgs/{orgId}/projects/{projectId}',
    tags: ['Projects'],
    summary: 'Open one project from the admin console, owned or shared',
    description:
      "The ordinary kind-tagged detail, wrapped in which side this organization is on. `source: owned` means it created the project and may edit it; `source: shared` means another organization sent it in to be quoted, and `ownerOrg` names the sender. The spec inside is the same payload either way — what differs is the relationship, which is what a caller renders differently. 404 when the project is outside this organization's reach, rather than 403: whether an id exists elsewhere is not worth confirming.",
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse(
        'The project, with the side this org is on',
        adminProjectDetailSchema,
      ),
      400: errorResponse('Invalid organization or project id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('No admin access to this organization'),
      404: errorResponse("Project not found, or outside this organization's reach"),
      default: errorResponse('Unexpected error'),
    },
  });

  // Platform (god-mode) variant: any org's projects, authorized by platform membership.
  registry.registerPath({
    method: 'get',
    path: '/platform/organizations/{orgId}/projects',
    tags: ['Projects'],
    summary: "List any org's projects (filter by type, paged) — god-mode",
    description:
      'Same envelope as the customer list: omit `type` for every kind including `boxbuild`, or pass `type=boxbuild` for Box Build only.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid() }),
      query: listProjectsQuerySchema,
    },
    responses: {
      200: jsonResponse('A page of projects', projectListSchema),
      400: errorResponse('Invalid organization id or query parameters'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a platform member'),
      404: errorResponse('Organization not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  // Platform (god-mode): one project's full, kind-tagged detail (any kind).
  registry.registerPath({
    method: 'get',
    path: '/platform/organizations/{orgId}/projects/{projectId}',
    tags: ['Projects'],
    summary: "Get any project's full detail (kind-tagged) — god-mode",
    description:
      'Returns `{ type, project }` for any kind the org owns, including `boxbuild` (full Box Build record).',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({
        orgId: z.string().uuid(),
        projectId: z.string().uuid(),
      }),
    },
    responses: {
      200: jsonResponse('The project detail, discriminated by kind', projectDetailSchema),
      400: errorResponse('Invalid organization or project id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a platform member'),
      404: errorResponse('Organization or project not found'),
      default: errorResponse('Unexpected error'),
    },
  });
};
