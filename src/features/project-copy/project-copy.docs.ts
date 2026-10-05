import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import { projectCopyResultSchema } from './project-copy.schema.js';

/** OpenAPI registration for the project copy (vendor side). */
export const registerProjectCopyDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'post',
    path: '/vendor/orgs/{orgId}/rfq/projects/{projectId}/copy',
    tags: ['RFQ'],
    summary: "Create the platform vendor's own project from one shared with it",
    description:
      'Creates a NEW project, owned by the caller, holding a copy of the shared project — so ' +
      'the platform vendor can send it on to its own vendors without forwarding the customer ' +
      "the project belongs to. The customer's identity never reaches the copy, and the link " +
      'between the two appears on no customer or vendor response. ' +
      'Takes no body — `{projectId}` in the path is the ORIGIN, the project being copied, ' +
      'and the response names both ends of the link (`originProjectId`, `copyProjectId`) so ' +
      'the two cannot be confused. ' +
      "The copy is created as-is and edited afterwards, in the caller's " +
      'CUSTOMER portal, before its RFQ is sent. ' +
      'The copy carries NO offers and this endpoint prices nothing — neither distributor ' +
      'pricing on component-sourcing BOM lines nor the fabrication provider APIs (JLCPCB) run ' +
      'for it. On the copy the platform vendor is the buyer, so prices come from the vendors it ' +
      'asks. (The automatic copy fab create makes is the exception: its RFQ goes to JLCPCB and ' +
      "JLCPCB's API price is stored as JLCPCB's own offer on the copy.) " +
      'Files (BOM, Gerber, Pick & Place) are duplicated rather than shared, so the caller can ' +
      "replace or delete one before its vendors see it without touching the customer's " +
      'original. The creator recorded on the copy is the calling VENDOR membership. ' +
      'Supports component sourcing, PCB fabrication and PCB assembly; box build returns 422.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
    },
    responses: {
      201: jsonResponse(
        'The copy, and the link back to the original',
        projectCopyResultSchema,
      ),
      400: errorResponse('Invalid organization or project id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse(
        'Not a member of the org, or the org is not the platform vendor ' +
          '(PROJECT_COPY_NOT_PERMITTED)',
      ),
      404: errorResponse('Project not found, or not shared with this vendor'),
      409: errorResponse(
        'Already copied — `details` names the existing copy as `copyProjectId` ' +
          '(PROJECT_ALREADY_COPIED) — ' +
          'or the project is itself a copy (PROJECT_ALREADY_A_COPY)',
      ),
      422: errorResponse(
        'This project type cannot be copied yet (PROJECT_COPY_TYPE_UNSUPPORTED)',
      ),
      default: errorResponse('Unexpected error'),
    },
  });
};
