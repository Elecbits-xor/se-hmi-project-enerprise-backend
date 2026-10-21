import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import { demandOverviewSchema, projectDemandSchema } from './stock.demand.schema.js';

/*
 * What every per-project read says about where lines come from, so the vendor and customer
 * entries cannot describe the sources differently.
 */
const SOURCES_NOTE =
  'Lines come from the project’s own specification: a component sourcing BOM’s rows, a PCB ' +
  'assembly’s latest BOM file, a PCB fab order’s board (once per board ordered, matched to a ' +
  'PCB item by name), or the BOM files attached to a box build’s Component Sourcing stage ' +
  '(parsed on read; any that cannot be read are listed in `unreadFiles`, and their lines are ' +
  'missing).';

/** OpenAPI registration for the stock demand routes, on both trees. */
export const registerStockDemandDocs = (registry: OpenAPIRegistry): void => {
  const tags = ['Stock'];

  registry.registerPath({
    method: 'get',
    path: '/vendor/orgs/{orgId}/stock/demand',
    tags,
    summary: 'What every shared project needs, against your own stock',
    description:
      'Each shared project’s own coverage (as if the whole shelf were its own), plus a buy list ' +
      'across all of them: each part’s demand summed over the included projects and held ' +
      'against its usable stock counted once, so two projects cannot claim the same reel. ' +
      'Only usable stock counts (quality-cleared, in date, unblocked, not reserved, not ' +
      'customer free-issue). Every project type is included: component sourcing, PCB assembly, ' +
      'PCB fabrication and box build. Filter by RFQ status with `status` (repeatable). The two lists page independently ' +
      '(`projectsLimit`/`projectsOffset`, `partsLimit`/`partsOffset`, 20 by default, 100 max); ' +
      '`totals` always covers everything the filter includes, not the page. Read-only.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid() }),
      query: z.object({
        status: z.enum(['pending', 'submitted', 'accepted']).optional(),
        projectsLimit: z.number().int().min(1).max(100).optional(),
        projectsOffset: z.number().int().min(0).optional(),
        partsLimit: z.number().int().min(1).max(100).optional(),
        partsOffset: z.number().int().min(0).optional(),
      }),
    },
    responses: {
      200: jsonResponse(
        'Projects, the combined buy list, and totals',
        demandOverviewSchema,
      ),
      400: errorResponse('Invalid organization id or status'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a vendor member of the org, or no RFQ view permission'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/vendor/orgs/{orgId}/stock/demand/projects/{projectId}/to-buy.xlsx',
    tags,
    summary: 'Download one project’s "to buy" list as an Excel file',
    description:
      'Every line of the project that your usable stock does not cover, biggest gap first, with ' +
      'the quantity to buy, the requirement, usable stock, stock in IQC, status and your matching ' +
      'item. The same numbers as the per-project read. Cells are written as values, never ' +
      'formulas.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
    },
    responses: {
      200: {
        description: 'The workbook, as an attachment',
        content: {
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': {
            schema: z.string().openapi({ type: 'string', format: 'binary' }),
          },
        },
      },
      400: errorResponse('Invalid organization or project id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse(
        'Not a vendor member of the org, or access to the project revoked',
      ),
      404: errorResponse('Project not found, or not shared with this vendor'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/vendor/orgs/{orgId}/stock/demand/projects/{projectId}',
    tags,
    summary: 'One shared project’s requirement, line by line, against your own stock',
    description:
      'Each requirement line matched to your inventory within its own material kind (same ' +
      'catalog part, or the same MPN ignoring case and spacing), with the required quantity ' +
      '(per board × build quantity) and the matched item’s stock split into usable, pending ' +
      'IQC, on hold, expired and reserved. ' +
      SOURCES_NOTE +
      ' Read-only: nothing is reserved by reading it.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse('Per-line coverage and a project summary', projectDemandSchema),
      400: errorResponse('Invalid organization or project id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse(
        'Not a vendor member of the org, or access to the project revoked',
      ),
      404: errorResponse('Project not found, or not shared with this vendor'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/stock/demand/projects/{projectId}',
    tags,
    summary: 'One of your own projects, line by line, against your own stock',
    description:
      'The vendor check’s twin for a project the org owns: each requirement line matched to the ' +
      'org’s own inventory within its material kind, with the required quantity (per board × ' +
      'build quantity) and the matched item’s stock split into usable, pending IQC, on hold, ' +
      'expired and reserved. A box build’s HYBRID customer BOM (what the org supplies itself) ' +
      'is included here, unlike in a vendor’s check. ' +
      SOURCES_NOTE +
      ' Read-only.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse('Per-line coverage and a project summary', projectDemandSchema),
      400: errorResponse('Invalid organization or project id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a customer member of the org, or no stock view permission'),
      404: errorResponse('Project not found in this org'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/stock/demand/projects/{projectId}/to-buy.xlsx',
    tags,
    summary: 'Download one of your projects’ "to buy" list as an Excel file',
    description:
      'Every line of the project that the org’s usable stock does not cover, biggest gap first. ' +
      'The same numbers as the per-project read, in the same workbook the vendor export uses.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
    },
    responses: {
      200: {
        description: 'The workbook, as an attachment',
        content: {
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': {
            schema: z.string().openapi({ type: 'string', format: 'binary' }),
          },
        },
      },
      400: errorResponse('Invalid organization or project id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a customer member of the org, or no stock view permission'),
      404: errorResponse('Project not found in this org'),
      default: errorResponse('Unexpected error'),
    },
  });
};
