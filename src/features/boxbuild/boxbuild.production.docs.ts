import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import type { ZodType } from 'zod';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import { BOXBUILD_SECTIONS } from './boxbuild-sections/index.js';
import {
  attachMediaSchema,
  boxBuildDashboardSchema,
  recordRunSchema,
  registerUnitsSchema,
  stageNoteSchema,
  stageStatusSchema,
  updateProductionSchema,
  updateReworkSchema,
  vendorProductionSchema,
} from './boxbuild.production.schema.js';

const VENDOR_BASE = '/vendor/orgs/{orgId}/boxbuild/projects/{projectId}/production';
const CUSTOMER_BASE = '/customer/orgs/{orgId}/boxbuild';

const projectParams = z.object({
  orgId: z.string().uuid(),
  projectId: z.string().uuid(),
});

const GATE_NOTE =
  'Writes need the caller to be the COMMITTED vendor (its PO/PI agreement past `po_issued`, else ' +
  '403 BOXBUILD_NOT_COMMITTED_VENDOR) and the order to be paid or partially paid (else 409 ' +
  'BOXBUILD_PRODUCTION_NOT_PAID). While the project is on hold every write except a PATCH with ' +
  '`hold: null` is refused with 409 BOXBUILD_PRODUCTION_ON_HOLD. Every write returns 200 with the ' +
  'whole updated VendorProduction.';

/** The responses every vendor write shares; `extra` adds the write's own refusals. */
const writeResponses = (
  extra: Record<number, ReturnType<typeof errorResponse>> = {},
) => ({
  200: jsonResponse('The updated production', vendorProductionSchema),
  400: errorResponse('Invalid ids or body'),
  401: errorResponse('Not authenticated'),
  403: errorResponse(
    'Not a vendor member, share revoked (RFQ_ACCESS_REVOKED), or not the committed vendor (BOXBUILD_NOT_COMMITTED_VENDOR)',
  ),
  404: errorResponse('Project not shared with this vendor, or not a box build'),
  409: errorResponse(
    'Order not paid (BOXBUILD_PRODUCTION_NOT_PAID), on hold (BOXBUILD_PRODUCTION_ON_HOLD), or the project was closed as built offline (BOXBUILD_EXECUTED_OFFLINE)',
  ),
  ...extra,
  default: errorResponse('Unexpected error'),
});

const vendorWrite = (input: {
  method: 'post' | 'put' | 'patch' | 'delete';
  path: string;
  summary: string;
  description: string;
  params: z.ZodObject;
  body?: ZodType;
  extra?: Record<number, ReturnType<typeof errorResponse>>;
}) => ({
  method: input.method,
  path: `${VENDOR_BASE}${input.path}`,
  tags: ['Box Build'],
  summary: input.summary,
  description: `${input.description} ${GATE_NOTE}`,
  security: [{ bearerAuth: [] }],
  request: input.body
    ? { params: input.params, body: jsonBody(input.body) }
    : { params: input.params },
  responses: writeResponses(input.extra),
});

export const registerBoxBuildProductionDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: `${CUSTOMER_BASE}/projects/{projectId}/dashboard`,
    tags: ['Box Build'],
    summary: 'The box build dashboard (customer)',
    description:
      'The one response every dashboard tab renders from: the derived `dashboardPhase`, eight ' +
      'stations in section order, what is waiting on the customer, units with their runs, rework ' +
      'tickets (worst severity first), media with short-lived presigned URLs, the accepted quote ' +
      'in customer-facing figures, and the order’s payment milestones. Station counters are ' +
      'derived from the unit rows on every read, never stored.',
    security: [{ bearerAuth: [] }],
    request: { params: projectParams },
    responses: {
      200: jsonResponse('The dashboard', boxBuildDashboardSchema),
      400: errorResponse('Invalid project id'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of this org'),
      404: errorResponse('Project not found in this org'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: VENDOR_BASE,
    tags: ['Box Build'],
    summary: 'Production on a box build (vendor)',
    description:
      '`dashboard` is present once this vendor is the committed vendor, even before payment, and ' +
      'null otherwise. `productionOpen` is true once the order is paid or partially paid; ' +
      '`allowedActions` lists every write only while it is.',
    security: [{ bearerAuth: [] }],
    request: { params: projectParams },
    responses: {
      200: jsonResponse('Production state', vendorProductionSchema),
      400: errorResponse('Invalid project id'),
      401: errorResponse('Not authenticated'),
      403: errorResponse(
        'Not a vendor member, or the share has been revoked (RFQ_ACCESS_REVOKED)',
      ),
      404: errorResponse('Project not shared with this vendor, or not a box build'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath(
    vendorWrite({
      method: 'patch',
      path: '',
      summary: 'Update the production header (vendor)',
      description:
        'Priority, target delivery date, project manager, and the hold. An absent field is left ' +
        'alone and `null` clears it. `hold: { reason }` puts the project on hold, recording the ' +
        'phase it interrupted; `hold: null` resumes it.',
      params: projectParams,
      body: updateProductionSchema,
    }),
  );

  const stageParams = projectParams.extend({ stage: z.enum(BOXBUILD_SECTIONS) });

  registry.registerPath(
    vendorWrite({
      method: 'post',
      path: '/stages/{stage}/start',
      summary: 'Start a batch stage (vendor)',
      description:
        'Batch stages only (400 BOXBUILD_NOT_BATCH_STAGE); unit stages move by runs. The first ' +
        'start of anything also starts production.',
      params: stageParams,
      body: stageNoteSchema,
    }),
  );

  registry.registerPath(
    vendorWrite({
      method: 'post',
      path: '/stages/{stage}/complete',
      summary: 'Complete a batch stage (vendor)',
      description:
        'Batch stages only (400 BOXBUILD_NOT_BATCH_STAGE). The stage must be IN_PROGRESS, else ' +
        '409 BOXBUILD_STAGE_NOT_STARTED.',
      params: stageParams,
      body: stageNoteSchema,
    }),
  );

  registry.registerPath(
    vendorWrite({
      method: 'put',
      path: '/stages/{stage}/status',
      summary: 'Set a batch stage status (vendor)',
      description:
        'Batch stages only (400 BOXBUILD_NOT_BATCH_STAGE); a stage the customer supplies is 409 ' +
        'BOXBUILD_STAGE_CUSTOMER_SUPPLIED. Any status may follow any other. NOT_STARTED clears ' +
        'both dates; every other status keeps the first start; COMPLETED alone sets ' +
        'completedAt. The first status other than NOT_STARTED also starts production.',
      params: stageParams,
      body: stageStatusSchema,
    }),
  );

  registry.registerPath(
    vendorWrite({
      method: 'post',
      path: '/units',
      summary: 'Register units (vendor)',
      description:
        'Either explicit serials, or `count` + `prefix`, numbered `${prefix}-nnnn` from the ' +
        'highest number already used under that prefix. Units start at productAssembly. The ' +
        'total cannot exceed the project’s totalUnits (409 BOXBUILD_UNIT_LIMIT); a serial ' +
        'already on the project is 409 BOXBUILD_SERIAL_TAKEN.',
      params: projectParams,
      body: registerUnitsSchema,
    }),
  );

  registry.registerPath(
    vendorWrite({
      method: 'post',
      path: '/units/{unitId}/runs',
      summary: 'Record a unit run (vendor)',
      description:
        'A PASS moves the unit to the next unit stage, or completes it at packaging. A FAIL puts ' +
        'it in rework and opens a PENDING ticket from `defect` in the same transaction; `defect` ' +
        'is required on a FAIL. Refused with 409 BOXBUILD_UNIT_NOT_WORKABLE for a unit in ' +
        'rework, completed or scrapped, and 409 BOXBUILD_UNIT_WRONG_STAGE when `stage` is not ' +
        'where the unit is. A batch stage is 400 BOXBUILD_NOT_UNIT_STAGE.',
      params: projectParams.extend({ unitId: z.string().uuid() }),
      body: recordRunSchema,
    }),
  );

  registry.registerPath(
    vendorWrite({
      method: 'patch',
      path: '/rework/{ticketId}',
      summary: 'Update a rework ticket (vendor)',
      description:
        'RESOLVED sends the unit back to testingAndValidation for a retest; SCRAPPED scraps it. ' +
        'Both move the unit in the same transaction. A closed ticket cannot change status ' +
        '(409 BOXBUILD_REWORK_CLOSED).',
      params: projectParams.extend({ ticketId: z.string().uuid() }),
      body: updateReworkSchema,
    }),
  );

  registry.registerPath(
    vendorWrite({
      method: 'post',
      path: '/media',
      summary: 'Attach production media (vendor)',
      description:
        '`documentId` is the id returned by POST /vendor/orgs/{orgId}/uploads/boxbuild-production-media. ' +
        'Any other document of the org, or another org’s, is a 404 ' +
        '(BOXBUILD_MEDIA_DOCUMENT_NOT_FOUND).',
      params: projectParams,
      body: attachMediaSchema,
    }),
  );

  registry.registerPath(
    vendorWrite({
      method: 'delete',
      path: '/media/{mediaId}',
      summary: 'Remove production media (vendor)',
      description:
        'Takes the media off the project. The uploaded document itself is kept.',
      params: projectParams.extend({ mediaId: z.string().uuid() }),
    }),
  );
};
