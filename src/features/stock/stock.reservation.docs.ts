import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  releaseReservationSchema,
  materialReservationEventListSchema,
  reservationEventListSchema,
  reservationListSchema,
  setReservationResultSchema,
  setReservationSchema,
} from './stock.reservation.schema.js';

// The PUT's project: one shared with the vendor as an RFQ.
const PROJECT =
  'a project shared with you as an RFQ, held against your own stock. 404 when the project ' +
  'was not shared with you';

/** OpenAPI registration for the stock reservation routes, on the vendor tree. */
export const registerStockReservationDocs = (registry: OpenAPIRegistry): void => {
  const tags = ['Stock'];
  const errors = {
    401: errorResponse('Missing, invalid, or expired token'),
    403: errorResponse('Not a member of the org, or missing the permission'),
    default: errorResponse('Unexpected error'),
  };

  const base = '/vendor/orgs/{orgId}/stock/reservations';

  registry.registerPath({
    method: 'put',
    path: `${base}/projects/{projectId}/materials/{materialId}`,
    tags,
    summary: 'Set how much of an item is reserved for a project',
    description:
      `A soft reservation of ${PROJECT}. One call creates, changes or releases it: send the ` +
      'quantity wanted and `0` to release. Only an increase is checked: it cannot exceed what ' +
      'the project needs of the item (400 `RESERVATION_EXCEEDS_NEED`), nor the usable stock no ' +
      'other project holds (409 `RESERVATION_EXCEEDS_FREE_STOCK`, with `free`). Usable means ' +
      'quality-cleared, in date, unblocked and not customer free-issue. Lowering or releasing ' +
      'always succeeds — until the customer accepts your quote: from then until its order is ' +
      "closed or cancelled the project's reservations are locked (409 `RESERVATION_LOCKED`). `holdUntil` is REQUIRED whenever `quantity` > 0 and cannot be before today " +
      '(400 `RESERVATION_HOLD_IN_PAST`). It is the last DAY held (`YYYY-MM-DD`), stored and returned as ' +
      'the end of that day in India, and a nightly job (00:05 IST) releases it once passed, ' +
      'as `auto_released`. Every quantity change ' +
      'writes a history event. Needs `stock:reserve`.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({
        orgId: z.string().uuid(),
        projectId: z.string().uuid(),
        materialId: z.string().uuid(),
      }),
      body: jsonBody(setReservationSchema),
    },
    responses: {
      200: jsonResponse(
        'The live reservation, or null when released',
        setReservationResultSchema,
      ),
      400: errorResponse(
        'Invalid body (including a missing hold date); a past hold date; the project does not need the item; or more than it needs',
      ),
      404: errorResponse('Project or item not found'),
      409: errorResponse(
        "Not enough free stock, or the project's reservations are locked",
      ),
      ...errors,
    },
  });

  registry.registerPath({
    method: 'get',
    path: base,
    tags,
    summary: 'List the org’s stock reservations',
    description:
      'Reservations with their item, project, customer and RFQ status, most recently changed ' +
      'first. Each carries the item’s usable, reserved and free stock, and `shortQty` when ' +
      'the item’s reservations now promise more than is usable. Filter by project, item, ' +
      'customer, `status` (repeatable; live ones by default), `holdPassed` and `mine`. Needs ' +
      '`stock:view`.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid() }),
      query: z.object({
        projectId: z.string().uuid().optional(),
        materialId: z.string().uuid().optional(),
        customerOrgId: z.string().uuid().optional(),
        status: z.enum(['active', 'released', 'consumed']).optional(),
        holdPassed: z.enum(['true', 'false']).optional(),
        mine: z.enum(['true', 'false']).optional(),
        limit: z.number().int().min(1).max(200).optional(),
        offset: z.number().int().min(0).optional(),
      }),
    },
    responses: {
      200: jsonResponse('A page of reservations', reservationListSchema),
      400: errorResponse('Invalid query'),
      ...errors,
    },
  });

  registry.registerPath({
    method: 'get',
    path: `${base}/events`,
    tags,
    summary: 'One item’s reservation history, across every project',
    description:
      'Every reserve, change, release, expiry and use of the item, newest first, with the ' +
      'project, who made it and its note — a shipment that used a reservation says which. ' +
      'Needs `stock:view`.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid() }),
      query: z.object({
        materialId: z.string().uuid(),
        limit: z.number().int().min(1).max(100).optional(),
        offset: z.number().int().min(0).optional(),
      }),
    },
    responses: {
      200: jsonResponse('The history, newest first', materialReservationEventListSchema),
      400: errorResponse('Invalid query'),
      ...errors,
    },
  });

  registry.registerPath({
    method: 'get',
    path: `${base}/{id}/events`,
    tags,
    summary: 'One reservation’s history',
    description:
      'Every reserve, change and release, oldest first, with who made it. Needs `stock:view`.',
    security: [{ bearerAuth: [] }],
    request: { params: z.object({ orgId: z.string().uuid(), id: z.string().uuid() }) },
    responses: {
      200: jsonResponse('The history', reservationEventListSchema),
      404: errorResponse('Reservation not found'),
      ...errors,
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${base}/{id}/release`,
    tags,
    summary: 'Release a reservation',
    description:
      'Gives the reservation’s stock back. The optional note is kept on the history event. ' +
      'Needs `stock:reserve`.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), id: z.string().uuid() }),
      body: jsonBody(releaseReservationSchema),
    },
    responses: {
      204: { description: 'Released' },
      404: errorResponse('Reservation not found'),
      409: errorResponse('Already released, or locked because the quote was accepted'),
      ...errors,
    },
  });
};
