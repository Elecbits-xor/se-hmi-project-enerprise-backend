import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import { UPLOAD_TYPES } from './upload.config.js';
import { deleteFilesSchema, uploadResponseSchema } from './upload.schema.js';

/** OpenAPI registration for the generic upload route. */
export const registerUploadDocs = (registry: OpenAPIRegistry): void => {
  const filesForm = z.object({
    files: z.array(z.string().openapi({ format: 'binary' })),
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/uploads/{fileType}',
    tags: ['Uploads'],
    summary: `Upload one or more files of a given type (${UPLOAD_TYPES.join(', ')})`,
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({
        orgId: z.string().uuid(),
        fileType: z.string(),
      }),
      body: {
        required: true,
        content: { 'multipart/form-data': { schema: filesForm } },
      },
    },
    responses: {
      201: jsonResponse(
        'Uploaded (per-file result varies by type)',
        uploadResponseSchema,
      ),
      400: errorResponse('No files, unsupported extension/type, or too many files'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Unknown file type'),
      413: errorResponse('A file exceeds the size limit'),
      422: errorResponse('A file is empty or invalid'),
      500: errorResponse('Uploads not configured (S3_BUCKET missing)'),
      default: errorResponse('Unexpected error'),
    },
  });

  // Platform (god-mode): an admin uploads files FOR the customer org in the path.
  registry.registerPath({
    method: 'post',
    path: '/platform/organizations/{orgId}/uploads/{fileType}',
    tags: ['Platform'],
    summary: `Upload files of a given type for a customer org (${UPLOAD_TYPES.join(', ')}) — god-mode`,
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({
        orgId: z.string().uuid(),
        fileType: z.string(),
      }),
      body: {
        required: true,
        content: { 'multipart/form-data': { schema: filesForm } },
      },
    },
    responses: {
      201: jsonResponse(
        'Uploaded (per-file result varies by type)',
        uploadResponseSchema,
      ),
      400: errorResponse('No files, unsupported extension/type, or too many files'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a platform member'),
      404: errorResponse('Organization or unknown file type not found'),
      413: errorResponse('A file exceeds the size limit'),
      422: errorResponse('A file is empty or invalid'),
      500: errorResponse('Uploads not configured (S3_BUCKET missing)'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/customer/orgs/{orgId}/uploads/{fileType}',
    tags: ['Uploads'],
    summary: 'Delete files by their S3 keys (batch)',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), fileType: z.string() }),
      body: jsonBody(deleteFilesSchema),
    },
    responses: {
      204: { description: 'Deleted' },
      400: errorResponse('Validation error'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member, or a key outside this organization'),
      404: errorResponse('Unknown file type'),
      500: errorResponse('Uploads not configured (S3_BUCKET missing)'),
      default: errorResponse('Unexpected error'),
    },
  });

  // Platform (god-mode): an admin deletes files under the customer org in the path.
  registry.registerPath({
    method: 'delete',
    path: '/platform/organizations/{orgId}/uploads/{fileType}',
    tags: ['Platform'],
    summary: "Delete a customer org's files by their S3 keys (batch) — god-mode",
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), fileType: z.string() }),
      body: jsonBody(deleteFilesSchema),
    },
    responses: {
      204: { description: 'Deleted' },
      400: errorResponse('Validation error'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a platform member, or a key outside this organization'),
      404: errorResponse('Organization or unknown file type not found'),
      500: errorResponse('Uploads not configured (S3_BUCKET missing)'),
      default: errorResponse('Unexpected error'),
    },
  });
};
