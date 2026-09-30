import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  createVendorReturnNoteSchema,
  eligibleReturnNcrListResponseSchema,
  listEligibleNcrsQuerySchema,
  listVendorReturnNotesQuerySchema,
  vendorReturnNoteListResponseSchema,
  vendorReturnNoteResponseSchema,
} from './ncr.return-note.schema.js';

const TAG = 'Quality - Vendor Return Notes';

export function registerNcrReturnNoteDocs(registry: OpenAPIRegistry): void {
  const orgParam = z.object({
    orgId: z.string().uuid().openapi({ description: 'Organization UUID' }),
  });
  const itemParam = orgParam.extend({
    id: z.string().uuid().openapi({ description: 'Vendor return note UUID' }),
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/ncrs/return-notes',
    tags: [TAG],
    summary: 'List return and replacement notes',
    description:
      'Newest first. `search` matches the note number and vendor, and also any NCR number or ' +
      'part number on the note, so a report can be traced to the note it went out on.',
    security: [{ bearerAuth: [] }],
    request: { params: orgParam, query: listVendorReturnNotesQuerySchema },
    responses: {
      200: jsonResponse('Return notes', vendorReturnNoteListResponseSchema),
      403: errorResponse('Missing `vendor-return-note:view`'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/ncrs/return-notes/eligible-ncrs',
    tags: [TAG],
    summary: 'List NCRs a return note can be issued for',
    description:
      'NCRs whose return-to-vendor disposition is approved (open for shipping, or closed) and ' +
      'that are not on a note yet. One note covers one inward, so `inwardId` groups the reports ' +
      "that may share a note; pass `ncrId` to get only those from that report's inward.",
    security: [{ bearerAuth: [] }],
    request: { params: orgParam, query: listEligibleNcrsQuerySchema },
    responses: {
      200: jsonResponse('Returnable NCRs', eligibleReturnNcrListResponseSchema),
      403: errorResponse('Missing `vendor-return-note:create`'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/ncrs/return-notes',
    tags: [TAG],
    summary: 'Issue a return or replacement note',
    description:
      'Paperwork only: moves no stock and needs no approval. Vendor, project, parts, lots and ' +
      'quantities are read off the NCRs. 404 `NCR_NOT_FOUND`, 422 `NCR_NOT_RETURN_TO_VENDOR`, ' +
      '409 `NCR_ALREADY_ON_RETURN_NOTE`, 422 `NOTHING_TO_RETURN`, 422 ' +
      '`INWARD_MISMATCH`.',
    security: [{ bearerAuth: [] }],
    request: { params: orgParam, body: jsonBody(createVendorReturnNoteSchema) },
    responses: {
      201: jsonResponse('The issued note with its lines', vendorReturnNoteResponseSchema),
      400: errorResponse('Invalid body'),
      403: errorResponse('Missing `vendor-return-note:create`'),
      404: errorResponse('An NCR was not found'),
      409: errorResponse('An NCR is already on a return note'),
      422: errorResponse('The NCRs cannot go on one note'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/ncrs/return-notes/{id}',
    tags: [TAG],
    summary: 'Get one return note with its lines',
    security: [{ bearerAuth: [] }],
    request: { params: itemParam },
    responses: {
      200: jsonResponse('The note, as printed', vendorReturnNoteResponseSchema),
      403: errorResponse('Missing `vendor-return-note:view`'),
      404: errorResponse('Return note not found'),
    },
  });
}
