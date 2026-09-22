import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import { boxbuildProjectFileSchema } from './boxbuild.files.schema.js';

/** Swagger for box build requirement files opened by a vendor. */
export const registerBoxBuildFilesDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: '/vendor/orgs/{orgId}/boxbuild/projects/{projectId}/files/{documentId}',
    tags: ['Box Build'],
    summary: "Open a file the customer attached to a box build's requirements (vendor)",
    description:
      'Returns the file and `downloadUrl`, a presigned link valid for a few minutes. The ' +
      '`documentId` comes from a `{ documentId, filename, … }` file reference inside a ' +
      "requirement section. Served only while the vendor's RFQ share is live, once the customer " +
      'has submitted the requirements, and only for a file the customer attached to this ' +
      'project that a saved section still names, as THIS vendor reads it: its own copy of the ' +
      'section where the customer has answered one of its change requests, the original ' +
      "otherwise — so a file that only appears in another vendor's copy is a 404. Any vendor " +
      'member of the org may call it.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({
        orgId: z.string().uuid(),
        projectId: z.string().uuid(),
        documentId: z.string().uuid(),
      }),
    },
    responses: {
      200: jsonResponse(
        'The file and a short-lived download link',
        boxbuildProjectFileSchema,
      ),
      400: errorResponse('Invalid project or document id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse(
        'Not a vendor member of this org, or the project is no longer shared with it (RFQ_ACCESS_REVOKED)',
      ),
      404: errorResponse(
        'Project not shared or not a box build, or no such file on it (BOXBUILD_FILE_NOT_FOUND)',
      ),
      409: errorResponse(
        'The customer has not submitted the requirements yet (BOXBUILD_REQUIREMENTS_NOT_SUBMITTED)',
      ),
      default: errorResponse('Unexpected error'),
    },
  });
};
