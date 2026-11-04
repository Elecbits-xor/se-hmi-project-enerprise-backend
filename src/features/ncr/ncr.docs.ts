import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from '../../shared/zod.js';
import { filedReportDownloadSchema } from '../../shared/pdf/report.schema.js';
import { registerNcrReturnNoteDocs } from './ncr.return-note.docs.js';
import {
  approveDispositionSchema,
  closeNcrSchema,
  createNcrSchema,
  eligibleIqcTaskListResponseSchema,
  listEligibleIqcTasksQuerySchema,
  listNcrsQuerySchema,
  ncrListResponseSchema,
  ncrResponseSchema,
  ncrSummaryResponseSchema,
  updateNcrSchema,
} from './ncr.schema.js';

export function registerNcrDocs(registry: OpenAPIRegistry): void {
  const orgParam = z.object({
    orgId: z.string().uuid().openapi({ description: 'Organization UUID' }),
  });

  const itemParam = orgParam.extend({
    id: z.string().uuid().openapi({ description: 'NCR UUID' }),
  });

  const iqcParam = orgParam.extend({
    iqcTaskId: z.string().uuid().openapi({ description: 'IQC Task UUID' }),
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/ncrs',
    tags: ['Quality - Non-Conformance Reports (NCR)'],
    summary: 'List NCRs',
    security: [{ bearerAuth: [] }],
    request: { params: orgParam, query: listNcrsQuerySchema },
    responses: {
      200: {
        description: 'List of NCRs',
        content: { 'application/json': { schema: ncrListResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/ncrs/summary',
    tags: ['Quality - Non-Conformance Reports (NCR)'],
    summary: 'Get NCR status counters',
    security: [{ bearerAuth: [] }],
    request: { params: orgParam },
    responses: {
      200: {
        description: 'NCR summary counters',
        content: { 'application/json': { schema: ncrSummaryResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/ncrs/eligible-iqc-tasks',
    tags: ['Quality - Non-Conformance Reports (NCR)'],
    summary: 'List failed IQC inspections an NCR can be raised from',
    description:
      'Inspections that recorded a failure and have no open or dispositioned NCR yet. Each row ' +
      'carries the severity and deficiency text the create call would write, so the picker can ' +
      'offer them as editable defaults.',
    security: [{ bearerAuth: [] }],
    request: { params: orgParam, query: listEligibleIqcTasksQuerySchema },
    responses: {
      200: {
        description: 'Failed IQC inspections available for a new NCR',
        content: { 'application/json': { schema: eligibleIqcTaskListResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/ncrs',
    tags: ['Quality - Non-Conformance Reports (NCR)'],
    summary: 'Raise an NCR against a failed IQC inspection',
    description:
      'Requires `iqcTaskId`. Part, vendor and material kind are read off the inspection, not the ' +
      "request body; so are `affectedQty` (its failed count) and `project` (its receipt's, or the " +
      "receipt's order's), which are fixed from then on. 422 `IQC_TASK_NOT_FAILED` if nothing failed on it, 409 `NCR_ALREADY_EXISTS` " +
      'if a report is already running against it.',
    security: [{ bearerAuth: [] }],
    request: {
      params: orgParam,
      body: { content: { 'application/json': { schema: createNcrSchema } } },
    },
    responses: {
      201: {
        description: 'Created NCR',
        content: { 'application/json': { schema: ncrResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/ncrs/from-iqc/{iqcTaskId}',
    tags: ['Quality - Non-Conformance Reports (NCR)'],
    summary: 'Create prefilled NCR from failed IQC task',
    security: [{ bearerAuth: [] }],
    request: { params: iqcParam },
    responses: {
      201: {
        description: 'Created NCR from IQC defect findings',
        content: { 'application/json': { schema: ncrResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/ncrs/{id}',
    tags: ['Quality - Non-Conformance Reports (NCR)'],
    summary: 'Get NCR details',
    security: [{ bearerAuth: [] }],
    request: { params: itemParam },
    responses: {
      200: {
        description: 'NCR details',
        content: { 'application/json': { schema: ncrResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/ncrs/{id}/report',
    tags: ['Quality - Non-Conformance Reports (NCR)'],
    summary: 'Download the NCR as a PDF',
    description:
      'Renders the NCR report on the server (the same content as the detail endpoint) and ' +
      'returns a short-lived download link. The PDF is stored and only rendered again when what ' +
      'it says changes; once the NCR is `closed` the stored report is frozen. `regenerated` says ' +
      'whether this call rendered it. 503 `PDF_RENDERER_UNAVAILABLE` where PDF rendering is not ' +
      'configured.',
    security: [{ bearerAuth: [] }],
    request: { params: itemParam },
    responses: {
      200: {
        description: 'A link to the NCR report PDF',
        content: { 'application/json': { schema: filedReportDownloadSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/customer/orgs/{orgId}/ncrs/{id}',
    tags: ['Quality - Non-Conformance Reports (NCR)'],
    summary: 'Update NCR details or bump revision',
    security: [{ bearerAuth: [] }],
    request: {
      params: itemParam,
      body: { content: { 'application/json': { schema: updateNcrSchema } } },
    },
    responses: {
      200: {
        description: 'Updated NCR',
        content: { 'application/json': { schema: ncrResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/ncrs/{id}/disposition',
    tags: ['Quality - Non-Conformance Reports (NCR)'],
    summary: 'Approve material disposition',
    security: [{ bearerAuth: [] }],
    request: {
      params: itemParam,
      body: { content: { 'application/json': { schema: approveDispositionSchema } } },
    },
    responses: {
      200: {
        description: 'Disposition approved',
        content: { 'application/json': { schema: ncrResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/ncrs/{id}/close',
    tags: ['Quality - Non-Conformance Reports (NCR)'],
    summary: 'Close NCR after disposition execution',
    description:
      'Closing is when the material actually moves: the approved disposition is posted to the ' +
      'stock ledger out of `rejected` in the same transaction that closes the report. A ' +
      '`sorting` disposition requires `sortedGoodQty` — the units the sort found good are ' +
      'released and the remainder stays rejected, awaiting its own disposition. The response ' +
      'carries `materialOutcome`, read back from the ledger.\n\n' +
      'Closed before the inspection is approved, the disposition acts on the failed units while ' +
      "they are still in quarantine: they move straight to what the decision says (a sort's " +
      'remainder to `rejected`), and the approval then releases only the rest. Closing before ' +
      'the inspection is submitted answers 409 `INSPECTION_NOT_SUBMITTED`.\n\n' +
      'A receipt with no warehouse booked no stock at its GRN, so closing books it first into ' +
      '`warehouseId` (saved on the receipt) and answers 422 `WAREHOUSE_REQUIRED` until one is ' +
      "sent. `use_as_is` and a sort's good units land in the bin holding the inspection's " +
      'passed units.',
    security: [{ bearerAuth: [] }],
    request: {
      params: itemParam,
      body: { content: { 'application/json': { schema: closeNcrSchema } } },
    },
    responses: {
      200: {
        description: 'Closed NCR, with what its disposition did to the material',
        content: { 'application/json': { schema: ncrResponseSchema } },
      },
      409: {
        description:
          'The inspection has not been submitted yet (INSPECTION_NOT_SUBMITTED)',
      },
      422: {
        description:
          'No disposition approved yet, a sorting close without a valid `sortedGoodQty`, or a ' +
          'receipt with no warehouse and none sent (WAREHOUSE_REQUIRED)',
      },
    },
  });

  registerNcrReturnNoteDocs(registry);
}
