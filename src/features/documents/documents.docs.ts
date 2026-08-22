import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  documentDetailSchema,
  documentListSchema,
  listDocumentsQuerySchema,
} from './documents.schema.js';

const orgParam = z.object({ orgId: z.string().uuid() });
const idParam = z.object({ orgId: z.string().uuid(), id: z.string().uuid() });

const BASE = '/customer/orgs/{orgId}/documents';

/** OpenAPI registration for the general document store. Read-only: uploading AND deleting
 *  are documented on the shared upload routes
 *  (POST / DELETE /customer/orgs/{orgId}/uploads/{fileType}), not here. */
export const registerDocumentsDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: BASE,
    tags: ['Documents'],
    summary: "List the org's documents (project / kind / search filters, paged)",
    description:
      'Every file the org has stored, newest first — the KYC papers gathered at onboarding, ' +
      'the invoices and inward invoices a project accumulates stage by stage, and the ' +
      'BOM / Gerber / Pick & Place uploads, which are recorded here as well as in their own ' +
      "tables. Filter by `projectId` for one project's paperwork, by `kind` for one label " +
      '(`bom`, `gerber`, `pnp`, or whatever a document was uploaded as), or by `search` ' +
      'over the original filename. Org-scoped: a document is only ever visible to the org ' +
      'that owns it.',
    security: [{ bearerAuth: [] }],
    request: { params: orgParam, query: listDocumentsQuerySchema },
    responses: {
      200: jsonResponse('A page of documents', documentListSchema),
      400: errorResponse('Invalid query parameters'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of this organization'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: `${BASE}/{id}`,
    tags: ['Documents'],
    summary: 'Get one document with a download URL',
    description:
      'The stored metadata plus `downloadUrl`, a presigned link valid for a few minutes. ' +
      'The link is minted per request and never stored — the signature is the ' +
      'authorization, so it is deliberately short-lived.',
    security: [{ bearerAuth: [] }],
    request: { params: idParam },
    responses: {
      200: jsonResponse('The document and its download link', documentDetailSchema),
      400: errorResponse('Invalid document id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of this organization'),
      404: errorResponse('Document not found'),
      default: errorResponse('Unexpected error'),
    },
  });
};
