import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from '../../shared/zod.js';
import {
  capaListResponseSchema,
  capaResponseSchema,
  createCapaSchema,
  eligibleNcrListResponseSchema,
  listCapasQuerySchema,
  listEligibleNcrsQuerySchema,
  updateCapaSchema,
} from './capa.schema.js';

export function registerCapaDocs(registry: OpenAPIRegistry): void {
  const orgParam = z.object({
    orgId: z.string().uuid().openapi({ description: 'Organization UUID' }),
  });

  const itemParam = orgParam.extend({
    id: z.string().uuid().openapi({ description: 'CAPA UUID' }),
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/capas',
    tags: ['Quality - Corrective and Preventive Actions (CAPA)'],
    summary: 'List CAPAs',
    security: [{ bearerAuth: [] }],
    request: { params: orgParam, query: listCapasQuerySchema },
    responses: {
      200: {
        description: 'List of CAPAs',
        content: { 'application/json': { schema: capaListResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/capas/eligible-ncrs',
    tags: ['Quality - Corrective and Preventive Actions (CAPA)'],
    summary: 'List the NCRs a CAPA can be opened against',
    description:
      "The org's NCRs, newest first, each with how many CAPAs already answer it. Feeds the " +
      'picker in the open-CAPA form.',
    security: [{ bearerAuth: [] }],
    request: { params: orgParam, query: listEligibleNcrsQuerySchema },
    responses: {
      200: {
        description: 'NCRs available for a new CAPA',
        content: { 'application/json': { schema: eligibleNcrListResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/capas',
    tags: ['Quality - Corrective and Preventive Actions (CAPA)'],
    summary: 'Open a new CAPA against an NCR',
    description:
      "Requires `ncrId`. The NCR is resolved in the caller's org, so a report from another " +
      'tenant is a 404 `NCR_NOT_FOUND`.',
    security: [{ bearerAuth: [] }],
    request: {
      params: orgParam,
      body: { content: { 'application/json': { schema: createCapaSchema } } },
    },
    responses: {
      201: {
        description: 'Created CAPA',
        content: { 'application/json': { schema: capaResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/capas/{id}',
    tags: ['Quality - Corrective and Preventive Actions (CAPA)'],
    summary: 'Get CAPA details',
    security: [{ bearerAuth: [] }],
    request: { params: itemParam },
    responses: {
      200: {
        description: 'CAPA details',
        content: { 'application/json': { schema: capaResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/customer/orgs/{orgId}/capas/{id}',
    tags: ['Quality - Corrective and Preventive Actions (CAPA)'],
    summary: 'Update CAPA investigation, action plan, or verification',
    security: [{ bearerAuth: [] }],
    request: {
      params: itemParam,
      body: { content: { 'application/json': { schema: updateCapaSchema } } },
    },
    responses: {
      200: {
        description: 'Updated CAPA',
        content: { 'application/json': { schema: capaResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/capas/{id}/close',
    tags: ['Quality - Corrective and Preventive Actions (CAPA)'],
    summary: 'Verify effectiveness and close CAPA',
    security: [{ bearerAuth: [] }],
    request: { params: itemParam },
    responses: {
      200: {
        description: 'Closed CAPA',
        content: { 'application/json': { schema: capaResponseSchema } },
      },
    },
  });
}
