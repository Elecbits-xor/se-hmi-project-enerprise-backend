import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  createScheduleItemSchema,
  projectScheduleSchema,
  scheduleItemCreatedSchema,
  scheduleVersionSavedSchema,
  updateScheduleItemSchema,
} from './project-schedule.schema.js';

const params = z.object({
  orgId: z.string().uuid(),
  projectId: z.string().uuid(),
});
const itemParams = params.extend({ itemId: z.string().uuid() });

const STATUS_NOTE =
  "Each stage's `status` is derived from its dates against today (India time), never stored: " +
  '`upcoming` before `startDate`, `in_progress` between the two, `ended` after `endDate`. ' +
  'Stages are ordered by start date, then end date, then name. Each schedule carries the ' +
  'earliest start and latest end across its stages.';

/**
 * OpenAPI registration for the project schedule (docs/47). Tagged **Projects**: a schedule is a
 * property of a project, whichever type it is.
 */
export const registerProjectScheduleDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/projects/{projectId}/schedule',
    tags: ['Projects'],
    summary: "Every vendor's schedule on this project",
    description:
      'One entry per vendor that has set at least one stage, read-only for the customer. Works ' +
      `for every project type.\n\n${STATUS_NOTE}`,
    security: [{ bearerAuth: [] }],
    request: { params },
    responses: {
      200: jsonResponse('The schedules on this project', projectScheduleSchema),
      400: errorResponse('Invalid organization or project id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of the org, or missing project-schedule:view'),
      404: errorResponse('Project not found, or not owned by this org'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/vendor/orgs/{orgId}/projects/{projectId}/schedule',
    tags: ['Projects'],
    summary: 'Your schedule on a project shared with you',
    description:
      "The vendor's own schedule only; other vendors' schedules are never visible. `schedules` " +
      'is empty until the first stage is added. Still readable after the customer relationship ' +
      `ends.\n\n${STATUS_NOTE}`,
    security: [{ bearerAuth: [] }],
    request: { params },
    responses: {
      200: jsonResponse("The vendor's schedule on this project", projectScheduleSchema),
      400: errorResponse('Invalid organization or project id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of the org, or missing project-schedule:view'),
      404: errorResponse('Project not found, or not shared with this vendor'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/vendor/orgs/{orgId}/projects/{projectId}/schedule/items',
    tags: ['Projects'],
    summary: 'Add a stage to your schedule',
    description:
      'The name is free text: there is no fixed list of stages for any project type.\n\n' +
      'Refusals:\n\n' +
      '- `400` — `endDate` before `startDate`, or a blank name.\n' +
      '- `400 SCHEDULE_ASSIGNEE_INVALID` — an assignee is not a member of this ' +
      'org.\n' +
      '- `403 RFQ_ACCESS_REVOKED` — the customer relationship is no longer active.\n' +
      '- `404` — the project was never shared with this vendor.',
    security: [{ bearerAuth: [] }],
    request: { params, body: jsonBody(createScheduleItemSchema) },
    responses: {
      201: jsonResponse(
        'The stage that was added, and the schedule version it saved',
        scheduleItemCreatedSchema,
      ),
      400: errorResponse(
        'Invalid request, dates out of order, or an invalid assignee list',
      ),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse(
        'Missing project-schedule:create, or the relationship has ended',
      ),
      404: errorResponse('Project not found, or not shared with this vendor'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/vendor/orgs/{orgId}/projects/{projectId}/schedule/items/{itemId}',
    tags: ['Projects'],
    summary: 'Edit a stage on your schedule',
    description:
      'Any subset of name, dates and assignees. `assigneeMembershipIds` replaces the ' +
      "stage's assignees with exactly that list; `[]` clears them. The date order is checked " +
      'against the stored stage, so moving one date alone ' +
      'is refused (`400 SCHEDULE_DATES_INVALID`) if it would land on the wrong side of the ' +
      'other.',
    security: [{ bearerAuth: [] }],
    request: { params: itemParams, body: jsonBody(updateScheduleItemSchema) },
    responses: {
      200: jsonResponse(
        'The schedule version the edit saved',
        scheduleVersionSavedSchema,
      ),
      400: errorResponse(
        'Invalid request, dates out of order, or an invalid assignee list',
      ),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse(
        'Missing project-schedule:update, or the relationship has ended',
      ),
      404: errorResponse('Project or stage not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/vendor/orgs/{orgId}/projects/{projectId}/schedule/items/{itemId}',
    tags: ['Projects'],
    summary: 'Delete a stage from your schedule',
    description:
      "Removes the stage outright. Scoped to the caller's own schedule, so another vendor's " +
      'stage answers `404`, the same as an id that never existed.',
    security: [{ bearerAuth: [] }],
    request: { params: itemParams },
    responses: {
      200: jsonResponse(
        'The schedule version the delete saved',
        scheduleVersionSavedSchema,
      ),
      400: errorResponse('Invalid organization, project, or stage id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse(
        'Missing project-schedule:delete, or the relationship has ended',
      ),
      404: errorResponse('Project or stage not found'),
      default: errorResponse('Unexpected error'),
    },
  });
};
