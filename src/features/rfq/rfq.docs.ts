import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonResponse, jsonBody } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  rfqInboxQuerySchema,
  rfqInboxSchema,
  rfqRecipientListSchema,
  sendRfqSchema,
  sharedProjectDetailSchema,
} from './rfq.schema.js';

/** OpenAPI registration for the RFQ-share routes (customer side). */
export const registerRfqDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/rfq/projects/{projectId}/recipients',
    tags: ['RFQ'],
    summary: "Share a project's RFQ with vendors",
    description:
      'Shares the project with one or more of the caller owner/admin. Every target must ' +
      'be an ACTIVE vendor of the caller AND platform-verified (KYC); otherwise the whole ' +
      'call is rejected (422). Idempotent — a vendor already on the RFQ is left as-is. ' +
      'Returns the full recipient set. Emails the sender, their org owner and each invited ' +
      "vendor's owner; email is best-effort and never fails the call.",
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
      body: jsonBody(sendRfqSchema),
    },
    responses: {
      201: jsonResponse('The project RFQ recipient set', rfqRecipientListSchema),
      400: errorResponse('Invalid id, or an unknown/empty field'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not an owner/admin of the organization'),
      404: errorResponse('Project not found'),
      409: errorResponse(
        'RFQ already shared with one or more of these vendors, or the project has an accepted quote (RFQ closed)',
      ),
      422: errorResponse(
        'One or more vendors are not eligible (not your vendor / not verified)',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/customer/orgs/{orgId}/rfq/projects/{projectId}/recipients/{vendorOrgId}',
    tags: ['RFQ'],
    summary: "Withdraw a project's RFQ from one vendor",
    description:
      'The unsend. Removes the vendor from the project, so it leaves their RFQ inbox, and ' +
      'revokes every file share on the project to or from them — the design files they were ' +
      'sent, their own uploads, and what they shared with you. Only while that vendor is still ' +
      '`pending` — once it has submitted a quote the RFQ cannot be withdrawn from it ' +
      '(RFQ_NOT_PENDING). Never for a vendor the platform added itself: elecbits, the ' +
      'distributors, JLCPCB or GHP (RFQ_DEFAULT_RECIPIENT). Returns the recipient set as it ' +
      'now stands.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({
        orgId: z.string().uuid(),
        projectId: z.string().uuid(),
        vendorOrgId: z.string().uuid(),
      }),
    },
    responses: {
      200: jsonResponse('The project RFQ recipient set', rfqRecipientListSchema),
      400: errorResponse('Invalid project or vendor org id'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Missing rfq:send'),
      404: errorResponse(
        'Project not found, or not sent to this vendor (RFQ_NOT_SHARED)',
      ),
      409: errorResponse(
        'The vendor has already quoted (RFQ_NOT_PENDING), or is a default vendor ' +
          '(RFQ_DEFAULT_RECIPIENT)',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/rfq/projects/{projectId}/recipients',
    tags: ['RFQ'],
    summary: 'List the vendors a project has been shared with',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse('The project RFQ recipient set', rfqRecipientListSchema),
      400: errorResponse('Invalid project id'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Project not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  // Vendor: the RFQ inbox — projects shared with the caller's vendor org.
  registry.registerPath({
    method: 'get',
    path: '/vendor/orgs/{orgId}/rfq',
    tags: ['RFQ'],
    summary: "The vendor's RFQ inbox (projects shared with this vendor)",
    description:
      'Projects customers have shared with this vendor org. Filter by `status` ' +
      '(`pending`/`submitted`; omit for all) and `search` (project name/description); paged, ' +
      'newest share first.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid() }),
      query: rfqInboxQuerySchema,
    },
    responses: {
      200: jsonResponse('A page of the RFQ inbox', rfqInboxSchema),
      400: errorResponse('Invalid query parameter'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      default: errorResponse('Unexpected error'),
    },
  });

  // Vendor: read a shared project's full spec (gated). Same kind-tagged detail the owner sees.
  registry.registerPath({
    method: 'get',
    path: '/vendor/orgs/{orgId}/rfq/projects/{projectId}',
    tags: ['RFQ'],
    summary: 'View a shared project (vendor) so it can be quoted',
    description:
      'The full project detail, with its `type` on the project — but only if the project was ' +
      'shared with this vendor AND the customer relationship is still active. A project not ' +
      'shared with the caller is a 404 (its existence is not confirmed). Beside it, `rfq` is ' +
      'where this vendor stands — its RFQ status and when it was shared — and copiedProjectId ' +
      'the project the CALLER has already created from this one, or null. Only the platform ' +
      'vendor can copy, so every other vendor reads null.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse('The shared project detail', sharedProjectDetailSchema),
      400: errorResponse('Invalid project id'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('The project is no longer shared with your organization'),
      404: errorResponse('Project not found / not shared with this vendor'),
      default: errorResponse('Unexpected error'),
    },
  });
};
