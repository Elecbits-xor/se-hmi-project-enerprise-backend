import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import {
  actForCustomerQuery,
  errorResponse,
  jsonBody,
  jsonResponse,
} from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import { ORG_FACES } from '../../shared/constants/constants.js';
import { UPLOAD_TYPES } from './upload.config.js';
import {
  deleteFilesSchema,
  orgFaceSchema,
  uploadBomTypeSchema,
  uploadResponseSchema,
} from './upload.schema.js';

/** OpenAPI registration for the generic upload route. */
export const registerUploadDocs = (registry: OpenAPIRegistry): void => {
  // The multipart body: the files themselves plus optional TEXT parts. `projectId` and `kindId` are
  // only read for `fileType=document` — a BOM, Gerber or Pick & Place file is placed on its
  // project when a project claims it, and is labelled with its own type. `bomType` is only read
  // for `fileType=bom`.
  const filesForm = z.object({
    files: z.array(z.string().openapi({ format: 'binary' })),
    projectId: z
      .string()
      .uuid()
      .optional()
      .openapi({
        description:
          'Place the uploaded documents on this project. Must be a project you can reach: ' +
          'the org that owns it, or a vendor holding its RFQ. Checked before anything is ' +
          'written, so an upload naming a project you cannot reach fails rather than ' +
          'leaving a stray file.\n\n' +
          "It places the file for YOU only — it appears in that project's file room for " +
          'your org, and for nobody else. Putting it in front of a counterparty is the ' +
          'separate, deliberate act of POST /documents/{id}/shares.\n\n' +
          'Omit for org-level papers (e.g. KYC), which belong to no project. Ignored for ' +
          'the typed file types.',
      }),
    kindId: z
      .string()
      .uuid()
      .optional()
      .openapi({
        description:
          'The id of an active document kind (GET /document-kinds), frozen onto the file as ' +
          '`kindSnapshot` — `{ id, code, name }` — which the document list shows and filters ' +
          'on. An id that names no kind is `400 DOCUMENT_KIND_UNKNOWN` ("Wrong document ' +
          'kind"), a withdrawn one `400 DOCUMENT_KIND_DISABLED`; omitted, the file is `other`. ' +
          "Ignored for the typed file types, which are labelled with their own type's kind.",
      }),
    bomType: uploadBomTypeSchema.optional().openapi({
      description:
        'The kind of BOM in the file: electrical, mechanical or other. REQUIRED when ' +
        '`fileType=bom` — missing or any other value is a 400. Ignored for every other file type.',
    }),
  });

  // The god-mode form: everything the org-scoped one takes, plus the face. Separate schema
  // rather than an optional field on the shared one, because here it is REQUIRED — platform
  // staff hold neither face, so there is nothing to infer it from.
  const platformFilesForm = filesForm.extend({
    portalType: orgFaceSchema.openapi({
      description:
        'Which side of the organization the files belong to. Required: staff act on either ' +
        'face, and a wrong guess files a document where the org can never see it. Show the ' +
        'caller a picker when the org holds both faces.',
    }),
  });

  // One arm per tree this router is mounted on. Generated rather than written out, so a
  // future mount cannot end up live but undocumented — which is what happened when the
  // vendor tree was added and only the customer path was registered here.
  for (const face of ORG_FACES) {
    registry.registerPath({
      method: 'post',
      path: `/${face}/orgs/{orgId}/uploads/{fileType}`,
      tags: ['Uploads'],
      summary: `Upload one or more files of a given type (${UPLOAD_TYPES.join(', ')})`,
      description:
        'The file is filed under the face of the tree it arrived through, and every later ' +
        'read is scoped by that — so a two-faced org keeps its two sides apart, and neither ' +
        "can reach or delete the other's files. Nothing in the request can change it.",
      security: [{ bearerAuth: [] }],
      request: {
        params: z.object({
          orgId: z.string().uuid(),
          fileType: z.string(),
        }),
        ...(face === 'customer' ? { query: actForCustomerQuery } : {}),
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
        400: errorResponse(
          'No files, unsupported extension/type, too many files, or a BOM without a valid bomType',
        ),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not a member of the organization'),
        404: errorResponse('Unknown file type'),
        413: errorResponse('A file exceeds the size limit'),
        422: errorResponse('A file is empty or invalid'),
        500: errorResponse('Uploads not configured (S3_BUCKET missing)'),
        default: errorResponse('Unexpected error'),
      },
    });
  }

  // Platform (god-mode): an admin uploads files FOR the customer org in the path.
  registry.registerPath({
    method: 'post',
    path: '/platform/organizations/{orgId}/uploads/{fileType}',
    tags: ['Uploads'],
    summary: `Upload files of a given type for a customer org (${UPLOAD_TYPES.join(', ')}) — god-mode`,
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({
        orgId: z.string().uuid(),
        fileType: z.string(),
      }),
      body: {
        required: true,
        content: { 'multipart/form-data': { schema: platformFilesForm } },
      },
    },
    responses: {
      201: jsonResponse(
        'Uploaded (per-file result varies by type)',
        uploadResponseSchema,
      ),
      400: errorResponse(
        'No files, unsupported extension/type, too many files, or a BOM without a valid bomType',
      ),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a platform member'),
      404: errorResponse('Organization or unknown file type not found'),
      413: errorResponse('A file exceeds the size limit'),
      422: errorResponse('A file is empty or invalid'),
      500: errorResponse('Uploads not configured (S3_BUCKET missing)'),
      default: errorResponse('Unexpected error'),
    },
  });

  for (const face of ORG_FACES) {
    registry.registerPath({
      method: 'delete',
      path: `/${face}/orgs/{orgId}/uploads/{fileType}`,
      tags: ['Uploads'],
      summary: 'Delete files by their S3 keys (batch)',
      description:
        "Bounded by the org AND this face: a key belonging to the org's other side matches " +
        'nothing and is skipped, so neither the record nor the stored object is touched. A ' +
        'key that matches nothing for any reason — already deleted, mistyped — is skipped ' +
        'the same way, which keeps the call idempotent rather than erroring.',
      security: [{ bearerAuth: [] }],
      request: {
        params: z.object({ orgId: z.string().uuid(), fileType: z.string() }),
        ...(face === 'customer' ? { query: actForCustomerQuery } : {}),
        body: jsonBody(deleteFilesSchema),
      },
      responses: {
        204: { description: 'Deleted (keys that matched nothing are skipped)' },
        400: errorResponse('Validation error'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not a member, or a key outside this organization'),
        404: errorResponse('Unknown file type'),
        500: errorResponse('Uploads not configured (S3_BUCKET missing)'),
        default: errorResponse('Unexpected error'),
      },
    });
  }

  // Platform (god-mode): an admin deletes files under the customer org in the path.
  registry.registerPath({
    method: 'delete',
    path: '/platform/organizations/{orgId}/uploads/{fileType}',
    tags: ['Uploads'],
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
