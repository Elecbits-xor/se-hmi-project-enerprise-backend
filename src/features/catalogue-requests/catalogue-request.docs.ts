import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import {
  CATALOGUE_KINDS,
  CATALOGUE_REQUEST_STATUSES,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import {
  approveCatalogueRequestSchema,
  catalogueRequestApprovalSchema,
  catalogueRequestListSchema,
  catalogueRequestSchema,
  createCatalogueRequestSchema,
  rejectCatalogueRequestSchema,
} from './catalogue-request.schema.js';

/**
 * OpenAPI registration for catalogue requests — one flow serving both platform lists, the units
 * and the packagings.
 */

const tags = ['Catalogue requests'];
const security = [{ bearerAuth: [] }];

const orgParam = z.object({ orgId: z.string().uuid() });
const requestParam = z.object({ id: z.string().uuid() });

const listQuery = z.object({
  kind: z.enum(CATALOGUE_KINDS).optional(),
  status: z.enum(CATALOGUE_REQUEST_STATUSES).optional(),
  limit: z.number().int().optional(),
  offset: z.number().int().optional(),
});

const unauthenticated = { 401: errorResponse('Not authenticated') };
const unexpected = { default: errorResponse('Unexpected error') };

export const registerCatalogueRequestDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'post',
    path: '/orgs/{orgId}/catalogue-requests',
    tags,
    summary: 'Ask the platform for a new unit or packaging',
    description:
      'The platform owns both lists — the units (`/uoms`) and the packagings (`/packagings`) — so ' +
      'an organization that needs an entry it cannot see asks for it here. **One endpoint for ' +
      'both**, discriminated on `kind`:\n\n' +
      '| `kind` | Body | Notes |\n' +
      '| --- | --- | --- |\n' +
      '| `uom` | `name`, `symbol`, `category`, optional `reason` | `category` is REQUIRED — a ' +
      'quantity is only comparable with another when both name the same dimension |\n' +
      '| `packaging` | `name`, optional `symbol`, optional `reason` | `category` is refused; a ' +
      'box measures nothing. `symbol` defaults to the name lower-cased |\n\n' +
      'Any member of the org may ask, through either face — the caller needs membership in ' +
      '`orgId` and nothing more. Platform staff review every request: approving creates the entry ' +
      '(possibly corrected) and links it here; rejecting records a reason, shown in ' +
      '`rejectReason`.\n\n' +
      '**Refused up front when the entry already exists** — by name, or by the symbol it would ' +
      'print: `409 UOM_ALREADY_EXISTS` or `409 PACKAGING_ALREADY_EXISTS`, with the existing ' +
      "entry's `code` and `status` in `error.details.existing`. A `disabled` status there means " +
      'it exists but was withdrawn — ask the platform to re-enable it rather than for a new one.' +
      '\n\n**One pending request per name, per kind, across the platform:** if another org already ' +
      'asked for the same name and it is still waiting, this is `409 CATALOGUE_REQUEST_PENDING`. ' +
      'Once that request is decided, the name can be asked for again.',
    security,
    request: { params: orgParam, body: jsonBody(createCatalogueRequestSchema) },
    responses: {
      201: jsonResponse('The request, pending', catalogueRequestSchema),
      400: errorResponse(
        'Validation error — an unknown field, a missing `category` on a unit request, or a ' +
          '`category` sent on a packaging request',
      ),
      403: errorResponse('Not a member of the organization'),
      409: errorResponse(
        'The entry already exists, or a request for it is already pending',
      ),
      ...unauthenticated,
      ...unexpected,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/orgs/{orgId}/catalogue-requests',
    tags,
    summary: "The org's requests for new units and packagings",
    description:
      'Pending first, then newest first. Filter by `kind` to see one catalogue at a time, and by ' +
      '`status`. `created` names the entry a request became once approved — its `code` is in the ' +
      'list `kind` points at; `rejectReason` is the answer when it was rejected. Any member of ' +
      'the org may read them, through either face.',
    security,
    request: { params: orgParam, query: listQuery },
    responses: {
      200: jsonResponse('A page of requests', catalogueRequestListSchema),
      400: errorResponse('Invalid query parameters'),
      403: errorResponse('Not a member of the organization'),
      ...unauthenticated,
      ...unexpected,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/platform/catalogue-requests',
    tags,
    summary: "Every org's catalogue requests",
    description:
      'The staff queue across every organization and both lists: **pending first**, then newest ' +
      'first. Filter with `status=pending` for what is waiting, and `kind` to work one catalogue ' +
      'at a time.',
    security,
    request: { query: listQuery },
    responses: {
      200: jsonResponse('A page of requests', catalogueRequestListSchema),
      400: errorResponse('Invalid query parameters'),
      403: errorResponse('No platform access'),
      ...unauthenticated,
      ...unexpected,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/platform/catalogue-requests/{id}/approve',
    tags,
    summary: 'Approve a request — create the unit or packaging',
    description:
      'Creates the entry in the list the request names and marks the request approved, in one ' +
      'transaction. An **empty body creates it exactly as asked**; send `name`, `symbol`, ' +
      '`category` or `description` to correct it on the way. The request keeps what the org asked ' +
      'for, and its `created` names what exists.\n\n' +
      '`category` applies to a unit request only — sending it on a packaging request is a `400`, ' +
      'not a silent ignore.\n\n' +
      'The response carries the request plus the entry under `uom` or `packaging`, whichever was ' +
      'created; the other is `null`.\n\n' +
      'A name or symbol taken since the request was filed is the same 409 a direct create gets ' +
      '(`UOM_NAME_EXISTS`, `PACKAGING_SYMBOL_EXISTS`, …); the request stays pending, so approve ' +
      'again with a correction. A request already decided is ' +
      '`409 CATALOGUE_REQUEST_NOT_PENDING`.',
    security,
    request: { params: requestParam, body: jsonBody(approveCatalogueRequestSchema) },
    responses: {
      200: jsonResponse(
        'The approved request and the entry it created',
        catalogueRequestApprovalSchema,
      ),
      400: errorResponse(
        'Validation error, an unknown field, or a category on a packaging',
      ),
      403: errorResponse('No platform access'),
      404: errorResponse('No request has that id'),
      409: errorResponse('Already decided, or the name / symbol / code is taken'),
      ...unauthenticated,
      ...unexpected,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/platform/catalogue-requests/{id}/reject',
    tags,
    summary: 'Reject a request',
    description:
      '`reason` is required — it is the only answer the org gets, shown as `rejectReason`. A ' +
      'request already decided is `409 CATALOGUE_REQUEST_NOT_PENDING`. The org may ask again ' +
      'later; that is a new request.',
    security,
    request: { params: requestParam, body: jsonBody(rejectCatalogueRequestSchema) },
    responses: {
      200: jsonResponse('The rejected request', catalogueRequestSchema),
      400: errorResponse('Validation error — `reason` missing'),
      403: errorResponse('No platform access'),
      404: errorResponse('No request has that id'),
      409: errorResponse('Already decided'),
      ...unauthenticated,
      ...unexpected,
    },
  });
};
