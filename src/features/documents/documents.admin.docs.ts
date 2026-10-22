import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  adminDocumentListSchema,
  listAdminDocumentsQuerySchema,
} from './documents.admin.schema.js';

const orgParam = z.object({ orgId: z.string().uuid() });

/** OpenAPI registration for the admin console's document list. */
export const registerAdminDocumentsDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: '/admin/orgs/{orgId}/documents',
    tags: ['Documents'],
    summary: "List the org's documents on both faces (admin console, paged)",
    description:
      'The customer and vendor document lists read as **one**, for the admin console. Every ' +
      'row carries `side`: `purchase` for the customer face, `sales` for the vendor face.\n\n' +
      '`side` narrows to one face; omitting it reads both. Everything else is the portal ' +
      "list's query and means the same: `source` picks the drive (`owned`, the default, or " +
      "`received`) and is never mixed, `projectId` reads that project's file room, and " +
      '`kind` / `search` / `sort` / `limit` / `offset` narrow and page.\n\n' +
      'Paging is across both faces: one query, not two lists joined in the browser.\n\n' +
      'Each face is gated on its own `document:view`; a face the caller cannot read is left ' +
      'out, and naming it in `side` is **403**. A project sits on one face only, so with ' +
      '`projectId` every row has the same `side`.\n\n' +
      'List only: download and upload stay on `/customer/...` and `/vendor/...`, chosen by ' +
      "the row's `side`.",
    security: [{ bearerAuth: [] }],
    request: { params: orgParam, query: listAdminDocumentsQuerySchema },
    responses: {
      200: jsonResponse('A page of documents across both faces', adminDocumentListSchema),
      400: errorResponse('Invalid query parameters'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of this organization, or no access to that side'),
      404: errorResponse('Project not found, or not one you can reach'),
      default: errorResponse('Unexpected error'),
    },
  });
};
