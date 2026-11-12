import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  boxbuildProjectFileSchema,
  boxbuildRequirementFileListSchema,
} from './boxbuild.files.schema.js';

/** Swagger for box build requirement files listed and opened by a vendor. */
export const registerBoxBuildFilesDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: '/vendor/orgs/{orgId}/boxbuild/projects/{projectId}/files',
    tags: ['Box Build'],
    summary:
      "List the files the customer attached to a box build's requirements (vendor)",
    description:
      'Every file `GET …/files/{documentId}` would serve to this vendor, each once with every ' +
      'section that names it (`placements`, with `boardIndex` for a per-board section). The ' +
      'sections are read as THIS vendor reads them: its own copy where the customer has answered ' +
      'one of its change requests, the original otherwise. Ordered by the first placement in the ' +
      "form's section order, then board, then file name. No download links: open each file " +
      'through that route when it is clicked. Box build writes no per-vendor document shares, ' +
      "so these files are not in the documents list. Served only while the vendor's RFQ share " +
      'is live and once the customer has submitted the requirements. Any vendor member of the ' +
      'org may call it.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({
        orgId: z.string().uuid(),
        projectId: z.string().uuid(),
      }),
    },
    responses: {
      200: jsonResponse(
        'The requirement files, possibly empty',
        boxbuildRequirementFileListSchema,
      ),
      400: errorResponse('Invalid project id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse(
        'Not a vendor member of this org, or the project is no longer shared with it (RFQ_ACCESS_REVOKED)',
      ),
      404: errorResponse('Project not shared with this vendor, or not a box build'),
      409: errorResponse(
        'The customer has not submitted the requirements yet (BOXBUILD_REQUIREMENTS_NOT_SUBMITTED)',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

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
