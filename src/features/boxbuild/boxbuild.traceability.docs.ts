import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  MAX_TRACE_CARTONS_PER_SAVE,
  MAX_TRACE_STAGES,
  MAX_TRACE_UNITS_PER_SAVE,
  projectClosureResponseSchema,
  saveClosureSchema,
  saveTraceCartonsSchema,
  saveTraceSetupSchema,
  saveTraceUnitsSchema,
  traceBatchResponseSchema,
  traceSetupResponseSchema,
  traceSummaryResponseSchema,
  traceUnitDetailResponseSchema,
  traceUnitListResponseSchema,
  traceUnitQuerySchema,
} from './boxbuild.traceability.schema.js';

const VENDOR_PROJECT = '/vendor/orgs/{orgId}/boxbuild/projects/{projectId}';
const CUSTOMER_PROJECT = '/customer/orgs/{orgId}/boxbuild/projects/{projectId}';

const projectParams = z.object({
  orgId: z.string().uuid(),
  projectId: z.string().uuid(),
});
const unitParams = projectParams.extend({ imei: z.string().regex(/^\d{15}$/) });

const TAGS = ['Box Build'];
const SECURITY = [{ bearerAuth: [] }];

const vendorGateErrors = {
  401: errorResponse('Missing, invalid, or expired token'),
  403: errorResponse(
    'Not a vendor member of this org, lacking the permission, or the project is no longer shared with it (RFQ_ACCESS_REVOKED)',
  ),
  default: errorResponse('Unexpected error'),
};
// The writes also need the caller to be the project's record keeper.
const KEEPER_RULE =
  ' Only the record keeper writes: the vendor committed to the build (its PO accepted) or, ' +
  'while no vendor is committed, Elecbits (403 BOXBUILD_RECORD_NOT_KEEPER).';
const keeperGateErrors = {
  ...vendorGateErrors,
  403: errorResponse(
    'Not a vendor member of this org, lacking the permission, no longer shared (RFQ_ACCESS_REVOKED), or not the record keeper (BOXBUILD_RECORD_NOT_KEEPER)',
  ),
};
const customerGateErrors = {
  401: errorResponse('Missing, invalid, or expired token'),
  403: errorResponse('Not a member of this organization, or lacking the permission'),
  default: errorResponse('Unexpected error'),
};
const PROJECT_404 = 'Project not shared with this vendor, or not a box build project';
const BAD_BODY =
  'Invalid project id, malformed JSON, or the body failed validation: `details.issues` lists up to 50 problems as { path, message } and `details.total` counts them all';
const WRITE_409 =
  'The stations are not set up yet (BOXBUILD_TRACE_NOT_SET_UP), or another vendor holds the traced build of this project (BOXBUILD_TRACE_OTHER_VENDOR)';

const UNIT_LIST_DESCRIPTION =
  'One page of the traced units in IMEI order, with `pagination` { total, limit, offset }. ' +
  '`search` matches any part of an IMEI, chip ID, PCB ID, battery SN, cable ID or carton ID; ' +
  '`status` filters on the unit status, `cartonId` on the carton, `stage` on the units holding ' +
  'a result at that station and, with `stageStatus`, that result. `limit` is 1-200 (50 by ' +
  "default). Each unit carries its carton's dispatch invoice and date.";

const SUMMARY_DESCRIPTION =
  'The traced build: its vendor, the stations in line order, unit totals by status, carton ' +
  'count, per station how many units hold each result (`pass`, `fail`, `done`, `pending`, ' +
  '`skipped`), and the cartons grouped by the invoice they left on (a null invoice for those ' +
  'with none on record). `summary` is null until the build is traced; `closure` is the ' +
  "project's closure as built offline, null when it has none.";

/**
 * Swagger for box build traceability — the per-unit trace of a build, written in batches by the
 * vendor that built it and read by that vendor and the customer — and the project closure.
 */
export const registerBoxBuildTraceabilityDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'put',
    path: `${VENDOR_PROJECT}/traceability/setup`,
    tags: TAGS,
    summary: 'Set the stations a build is traced through',
    description:
      `1-${MAX_TRACE_STAGES} stations in line order, each with a unique key, a label and the ` +
      'group of the line it belongs to; replaces the last set. The first setup makes the ' +
      "caller's org the owner of the project's trace: one vendor builds a project. A station " +
      'units already hold results for cannot be dropped (409 BOXBUILD_TRACE_STAGE_IN_USE, ' +
      '`details.stages`).' +
      KEEPER_RULE,
    security: SECURITY,
    request: { params: projectParams, body: jsonBody(saveTraceSetupSchema) },
    responses: {
      200: jsonResponse('The stations as saved', traceSetupResponseSchema),
      400: errorResponse(BAD_BODY),
      404: errorResponse(PROJECT_404),
      409: errorResponse(
        'Another vendor holds the traced build (BOXBUILD_TRACE_OTHER_VENDOR), or the setup drops a station in use (BOXBUILD_TRACE_STAGE_IN_USE)',
      ),
      ...vendorGateErrors,
    },
  });

  registry.registerPath({
    method: 'put',
    path: `${VENDOR_PROJECT}/traceability/cartons`,
    tags: TAGS,
    summary: 'Save a batch of master cartons',
    description:
      `1-${MAX_TRACE_CARTONS_PER_SAVE} cartons, created or replaced by \`cartonId\`: when ` +
      'each was packed, the units printed on it, its accessory packs and the invoice and date ' +
      'it was dispatched on. The body is read after the permission and RFQ-share checks, up to ' +
      '4 MB.' +
      KEEPER_RULE,
    security: SECURITY,
    request: { params: projectParams, body: jsonBody(saveTraceCartonsSchema) },
    responses: {
      200: jsonResponse(
        'How many were saved, created and updated',
        traceBatchResponseSchema,
      ),
      400: errorResponse(BAD_BODY),
      404: errorResponse(PROJECT_404),
      409: errorResponse(WRITE_409),
      413: errorResponse('The body is larger than 4 MB (BODY_LIMIT) or too complex'),
      ...vendorGateErrors,
    },
  });

  registry.registerPath({
    method: 'put',
    path: `${VENDOR_PROJECT}/traceability/units`,
    tags: TAGS,
    summary: 'Save a batch of traced units',
    description:
      `1-${MAX_TRACE_UNITS_PER_SAVE} units, created or replaced by IMEI (15 digits): the ` +
      'serials married to each (chip ID, PCB ID, battery SN, cable ID), its master carton, its ' +
      'status and its result at each traced station (status, station, time with offset, ' +
      'attempts, fail reason). Every station key must be one of the set-up stations (422 ' +
      'BOXBUILD_TRACE_UNKNOWN_STAGE, `details.stages`). The body is read after the permission ' +
      'and RFQ-share checks, up to 4 MB.' +
      KEEPER_RULE,
    security: SECURITY,
    request: { params: projectParams, body: jsonBody(saveTraceUnitsSchema) },
    responses: {
      200: jsonResponse(
        'How many were saved, created and updated',
        traceBatchResponseSchema,
      ),
      400: errorResponse(BAD_BODY),
      404: errorResponse(PROJECT_404),
      409: errorResponse(WRITE_409),
      413: errorResponse('The body is larger than 4 MB (BODY_LIMIT) or too complex'),
      422: errorResponse(
        'A unit names a station the build is not traced through (BOXBUILD_TRACE_UNKNOWN_STAGE)',
      ),
      ...vendorGateErrors,
    },
  });

  registry.registerPath({
    method: 'get',
    path: `${VENDOR_PROJECT}/traceability/summary`,
    tags: TAGS,
    summary: "The vendor's traced build of a project, summarised",
    description: `${SUMMARY_DESCRIPTION} A trace or closure another vendor holds reads as null.`,
    security: SECURITY,
    request: { params: projectParams },
    responses: {
      200: jsonResponse('The summary and the closure', traceSummaryResponseSchema),
      400: errorResponse('Invalid project id'),
      404: errorResponse(PROJECT_404),
      ...vendorGateErrors,
    },
  });

  registry.registerPath({
    method: 'get',
    path: `${VENDOR_PROJECT}/traceability/units`,
    tags: TAGS,
    summary: "List the vendor's traced units of a project",
    description: UNIT_LIST_DESCRIPTION,
    security: SECURITY,
    request: { params: projectParams, query: traceUnitQuerySchema },
    responses: {
      200: jsonResponse('One page of units', traceUnitListResponseSchema),
      400: errorResponse('Invalid project id or query'),
      404: errorResponse(
        `${PROJECT_404}, or the org has no traced build of it (BOXBUILD_TRACE_NOT_FOUND)`,
      ),
      ...vendorGateErrors,
    },
  });

  registry.registerPath({
    method: 'get',
    path: `${VENDOR_PROJECT}/traceability/units/{imei}`,
    tags: TAGS,
    summary: 'One traced unit, with its carton',
    description:
      "The unit's serials, status and result at every station it was traced through, and its " +
      'master carton (null when it was not packed, or the carton is not on record).',
    security: SECURITY,
    request: { params: unitParams },
    responses: {
      200: jsonResponse('The unit and its carton', traceUnitDetailResponseSchema),
      400: errorResponse('Invalid project id or IMEI'),
      404: errorResponse(
        `${PROJECT_404}, no traced build (BOXBUILD_TRACE_NOT_FOUND), or no such unit (BOXBUILD_TRACE_UNIT_NOT_FOUND)`,
      ),
      ...vendorGateErrors,
    },
  });

  registry.registerPath({
    method: 'put',
    path: `${VENDOR_PROJECT}/closure`,
    tags: TAGS,
    summary: 'Close a project as built and delivered offline (owner)',
    description:
      'Records that the project was built and delivered outside the production flow, on ' +
      '`completedOn` (not after today), with `deliveredUnits`; the dashboard phase reads ' +
      "COMPLETED for both sides from then on and the customer's project is locked as it is in " +
      'production. The stored phase is not changed, so withdrawing the closure restores the ' +
      'project as it was. Saving again corrects it; `closedAt` and `closedBy` then name that ' +
      'save. Refused while the production flow holds the build (409 ' +
      'BOXBUILD_PRODUCTION_ON_PLATFORM) or when another vendor closed it (409 ' +
      'BOXBUILD_CLOSURE_OTHER_VENDOR). Production writes are refused once a project is closed ' +
      '(409 BOXBUILD_EXECUTED_OFFLINE). Owners only.' +
      KEEPER_RULE,
    security: SECURITY,
    request: { params: projectParams, body: jsonBody(saveClosureSchema) },
    responses: {
      200: jsonResponse('The closure', projectClosureResponseSchema),
      400: errorResponse(BAD_BODY),
      404: errorResponse(PROJECT_404),
      409: errorResponse(
        'The production flow holds the build (BOXBUILD_PRODUCTION_ON_PLATFORM), or another vendor closed it (BOXBUILD_CLOSURE_OTHER_VENDOR)',
      ),
      ...keeperGateErrors,
    },
  });

  registry.registerPath({
    method: 'delete',
    path: `${VENDOR_PROJECT}/closure`,
    tags: TAGS,
    summary: 'Withdraw a project closure (owner)',
    description:
      'Takes back the closure as built offline: the project reads and locks as it did before. ' +
      'Only the vendor that closed it, while it is still the record keeper. Owners only.' +
      KEEPER_RULE,
    security: SECURITY,
    request: { params: projectParams },
    responses: {
      204: { description: 'Withdrawn' },
      400: errorResponse('Invalid project id'),
      404: errorResponse(
        `${PROJECT_404}, or the project is not closed (BOXBUILD_CLOSURE_NOT_FOUND)`,
      ),
      409: errorResponse('Another vendor closed it (BOXBUILD_CLOSURE_OTHER_VENDOR)'),
      ...keeperGateErrors,
    },
  });

  registry.registerPath({
    method: 'get',
    path: `${CUSTOMER_PROJECT}/traceability/summary`,
    tags: TAGS,
    summary: 'The traced build of a box build project, summarised (customer)',
    description: SUMMARY_DESCRIPTION,
    security: SECURITY,
    request: { params: projectParams },
    responses: {
      200: jsonResponse('The summary and the closure', traceSummaryResponseSchema),
      400: errorResponse('Invalid project id'),
      404: errorResponse('Box build project not found for this organization'),
      ...customerGateErrors,
    },
  });

  registry.registerPath({
    method: 'get',
    path: `${CUSTOMER_PROJECT}/traceability/units`,
    tags: TAGS,
    summary: 'List the traced units of a box build project (customer)',
    description: UNIT_LIST_DESCRIPTION,
    security: SECURITY,
    request: { params: projectParams, query: traceUnitQuerySchema },
    responses: {
      200: jsonResponse('One page of units', traceUnitListResponseSchema),
      400: errorResponse('Invalid project id or query'),
      404: errorResponse(
        'Box build project not found for this organization, or it has no traced build (BOXBUILD_TRACE_NOT_FOUND)',
      ),
      ...customerGateErrors,
    },
  });

  registry.registerPath({
    method: 'get',
    path: `${CUSTOMER_PROJECT}/traceability/units/{imei}`,
    tags: TAGS,
    summary: 'One traced unit of a box build project, with its carton (customer)',
    description:
      "The unit's serials, status and result at every station it was traced through, and its " +
      'master carton (null when it was not packed, or the carton is not on record).',
    security: SECURITY,
    request: { params: unitParams },
    responses: {
      200: jsonResponse('The unit and its carton', traceUnitDetailResponseSchema),
      400: errorResponse('Invalid project id or IMEI'),
      404: errorResponse(
        'Box build project not found for this organization, or no such unit (BOXBUILD_TRACE_UNIT_NOT_FOUND)',
      ),
      ...customerGateErrors,
    },
  });
};
