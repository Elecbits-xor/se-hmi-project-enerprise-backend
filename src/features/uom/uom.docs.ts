import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import {
  UOM_CATEGORIES,
  UOM_REQUEST_STATUSES,
  UOM_STATUSES,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import {
  approveUomRequestSchema,
  createUomRequestSchema,
  createUomSchema,
  rejectUomRequestSchema,
  uomListSchema,
  uomRequestApprovalSchema,
  uomRequestListSchema,
  uomRequestSchema,
  uomSchema,
  updateUomSchema,
} from './uom.schema.js';

/**
 * OpenAPI registration for the platform-wide UOM list and organizations' requests for new units.
 *
 * Two faces only: the neutral paths (`/uoms`, `/orgs/{orgId}/uom-requests`), which every
 * organization uses whichever portal it is in, and the platform paths, which are the only writers.
 */

const tags = ['Units of measure'];
const security = [{ bearerAuth: [] }];

const orgParam = z.object({ orgId: z.string().uuid() });
/** The unit is addressed by its code, not its uuid — see uom.platform.routes.ts for why. */
const codeParam = z.object({ code: z.string() });
const requestParam = z.object({ id: z.string().uuid() });

const listQuery = {
  search: z.string().optional(),
  category: z.enum(UOM_CATEGORIES).optional(),
  sort: z.enum(['asc', 'desc']).optional(),
  limit: z.number().int().optional(),
  offset: z.number().int().optional(),
};

const requestListQuery = z.object({
  status: z.enum(UOM_REQUEST_STATUSES).optional(),
  limit: z.number().int().optional(),
  offset: z.number().int().optional(),
});

const unauthenticated = { 401: errorResponse('Not authenticated') };
const notPlatform = { 403: errorResponse('No platform access') };
const unexpected = { default: errorResponse('Unexpected error') };

const LIST_DESCRIPTION =
  'Ordered by NAME, not by when a unit was added: this list is a picker someone scans with ' +
  'their eyes. The default page is the whole list (up to 200) — it is a few dozen rows. ' +
  '`search` matches the code, the name or the symbol. `category` narrows to one dimension, ' +
  'which is what a quantity field should do so a weight cannot be offered where a count ' +
  'belongs.\n\n' +
  '`counts` summarises the list for a header — `total`, `active`, `disabled`, and ' +
  '`categories` (DISTINCT categories in use). They are narrowed by `search` only, not by the ' +
  '`category` or `status` filters those numbers label, so `counts.total` differs from ' +
  '`pagination.total` whenever such a filter is applied.';

export const registerUomDocs = (registry: OpenAPIRegistry): void => {
  // --- Neutral ---------------------------------------------------------------

  registry.registerPath({
    method: 'get',
    path: '/uoms',
    tags,
    summary: 'List the units of measure',
    description:
      '**One list for the whole platform** — every organization, from either portal, reads the ' +
      'same units, so a quantity on a vendor’s quote and on the customer’s order name the same ' +
      'unit. Any signed-in user may read it.\n\n' +
      '**Active units only.** This is what an organization picks from, and a disabled unit is ' +
      'not pickable; a document that names one (an old order or receipt) returns it with the ' +
      'document. The counts are likewise over active units.\n\n' +
      'There is no single-unit endpoint: each row carries every field, so look a unit up in the ' +
      'list. An organization cannot create or edit a unit — it asks for one with ' +
      '`POST /orgs/{orgId}/uom-requests`.\n\n' +
      LIST_DESCRIPTION,
    security,
    request: { query: z.object(listQuery) },
    responses: {
      200: jsonResponse('A page of active units', uomListSchema),
      400: errorResponse('Invalid query parameters'),
      ...unauthenticated,
      ...unexpected,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/orgs/{orgId}/uom-requests',
    tags,
    summary: 'Ask the platform for a new unit of measure',
    description:
      'Any member of the org may ask, through either face — the caller needs membership in ' +
      '`orgId` and nothing more. Platform staff review every request: approving creates the ' +
      'unit (possibly with a corrected name, symbol or category) and links it here; rejecting ' +
      'records a reason, shown in `rejectReason`.\n\n' +
      '**Refused up front when the unit already exists** — by name (case-insensitively) or by ' +
      'the symbol it would print: `409 UOM_ALREADY_EXISTS`, with the existing unit’s `code` and ' +
      '`status` in `details`. A `disabled` status there means the unit exists but was ' +
      'withdrawn — ask the platform to re-enable it rather than for a new one.\n\n' +
      '**One pending request per unit name across the platform:** if another org already asked ' +
      'for the same name and it is still waiting, this is `409 UOM_REQUEST_PENDING`. Once that ' +
      'request is decided, the name can be asked for again.\n\n' +
      '`reason` is optional; say why the org needs the unit when it is not obvious.',
    security,
    request: { params: orgParam, body: jsonBody(createUomRequestSchema) },
    responses: {
      201: jsonResponse('The request, pending', uomRequestSchema),
      400: errorResponse(
        'Validation error — an unknown field, or a name with no letter or digit in it',
      ),
      403: errorResponse('Not a member of the organization'),
      409: errorResponse(
        'The unit already exists, or a request for it is already pending',
      ),
      ...unauthenticated,
      ...unexpected,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/orgs/{orgId}/uom-requests',
    tags,
    summary: "The org's requests for new units",
    description:
      'Newest first, filterable by `status`. `uom` names the unit a request became once ' +
      'approved; `rejectReason` is the answer when it was rejected. Any member of the org may ' +
      'read them, through either face.',
    security,
    request: { params: orgParam, query: requestListQuery },
    responses: {
      200: jsonResponse('A page of requests', uomRequestListSchema),
      400: errorResponse('Invalid query parameters'),
      403: errorResponse('Not a member of the organization'),
      ...unauthenticated,
      ...unexpected,
    },
  });

  // --- Platform --------------------------------------------------------------

  registry.registerPath({
    method: 'get',
    path: '/platform/uoms',
    tags,
    summary: 'List every unit of measure, disabled included',
    description:
      'The platform’s view of the list. Unlike the neutral list, disabled units are included ' +
      'and `status` filters on them.\n\n' +
      LIST_DESCRIPTION,
    security,
    request: {
      query: z.object({ ...listQuery, status: z.enum(UOM_STATUSES).optional() }),
    },
    responses: {
      200: jsonResponse('A page of units', uomListSchema),
      400: errorResponse('Invalid query parameters'),
      ...unauthenticated,
      ...notPlatform,
      ...unexpected,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/platform/uoms',
    tags,
    summary: 'Create a unit of measure',
    description:
      '`code` is NOT supplied: the server derives it from the name — `Nos` becomes `uom-nos`, ' +
      '`Sq. Dm` becomes `uom-sq-dm` — and it never changes afterwards, because other rows name ' +
      'it. Three things are unique across the platform, each with its own 409 code: the derived ' +
      'code (`UOM_CODE_EXISTS`, which really means two names slug the same — `Nos.` after ' +
      '`Nos`), the name case-insensitively (`UOM_NAME_EXISTS`), and the symbol exactly as typed ' +
      '(`UOM_SYMBOL_EXISTS`). The symbol is case-sensitive on purpose: `m` is a metre where `M` ' +
      'is the mega prefix.\n\n' +
      '**Choose `category` carefully — it cannot be changed later.** It decides whether two ' +
      'quantities are comparable at all, and every quantity recorded in the unit depends on it.',
    security,
    request: { body: jsonBody(createUomSchema) },
    responses: {
      201: jsonResponse('Unit created', uomSchema),
      400: errorResponse(
        'Validation error — an unknown field, or a name with no letter or digit in it',
      ),
      409: errorResponse('The code, name or symbol is already in use'),
      ...unauthenticated,
      ...notPlatform,
      ...unexpected,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/platform/uoms/{code}',
    tags,
    summary: 'Edit a unit, including disabling and re-enabling it',
    description:
      'By code, case-insensitively — `UOM-NOS` and `uom-nos` are the same unit. `name`, ' +
      '`symbol` and `description` are editable (a spelling fix should not need a new unit); the ' +
      'code does NOT follow a rename. **`category` cannot be changed** and is refused as an ' +
      'unknown field: re-filing a unit would re-file every quantity recorded in it — disable the ' +
      'unit and create the right one instead.\n\n' +
      '`status: "disabled"` retires a unit — there is no delete. It stops NEW references while ' +
      'every existing one keeps resolving; `status: "active"` brings it back. Sending `null` for ' +
      '`description` clears it; omitting a field leaves it untouched. An empty body is a 400.',
    security,
    request: { params: codeParam, body: jsonBody(updateUomSchema) },
    responses: {
      200: jsonResponse('The updated unit', uomSchema),
      400: errorResponse(
        'Validation error, an unknown field (including `category`), or an empty body',
      ),
      404: errorResponse('No unit has that code'),
      409: errorResponse('The new name or symbol is already in use'),
      ...unauthenticated,
      ...notPlatform,
      ...unexpected,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/platform/uom-requests',
    tags,
    summary: "Every org's requests for new units",
    description:
      'The staff queue across every organization: **pending first**, then newest first. ' +
      'Filter with `status=pending` for just the ones waiting on a decision.',
    security,
    request: { query: requestListQuery },
    responses: {
      200: jsonResponse('A page of requests', uomRequestListSchema),
      400: errorResponse('Invalid query parameters'),
      ...unauthenticated,
      ...notPlatform,
      ...unexpected,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/platform/uom-requests/{id}/approve',
    tags,
    summary: 'Approve a request — create the unit',
    description:
      'Creates the unit and marks the request approved, in one transaction. An **empty body ' +
      'creates it exactly as asked**; send `name`, `symbol`, `category` or `description` to ' +
      'correct it on the way. The request keeps what the org asked for, and its `uom` names ' +
      'what was created.\n\n' +
      'A name or symbol taken since the request was filed is the same 409 a direct create gets ' +
      '(`UOM_NAME_EXISTS`, `UOM_SYMBOL_EXISTS`, `UOM_CODE_EXISTS`); the request stays pending, ' +
      'so approve again with a correction. A request already decided is ' +
      '`409 UOM_REQUEST_NOT_PENDING`.',
    security,
    request: { params: requestParam, body: jsonBody(approveUomRequestSchema) },
    responses: {
      200: jsonResponse(
        'The approved request and the unit it created',
        uomRequestApprovalSchema,
      ),
      400: errorResponse('Validation error or an unknown field'),
      404: errorResponse('No request has that id'),
      409: errorResponse('Already decided, or the unit’s name / symbol / code is taken'),
      ...unauthenticated,
      ...notPlatform,
      ...unexpected,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/platform/uom-requests/{id}/reject',
    tags,
    summary: 'Reject a request',
    description:
      '`reason` is required — it is the only answer the org gets, shown as `rejectReason`. A ' +
      'request already decided is `409 UOM_REQUEST_NOT_PENDING`. The org may ask again later; ' +
      'that is a new request.',
    security,
    request: { params: requestParam, body: jsonBody(rejectUomRequestSchema) },
    responses: {
      200: jsonResponse('The rejected request', uomRequestSchema),
      400: errorResponse('Validation error — `reason` missing'),
      404: errorResponse('No request has that id'),
      409: errorResponse('Already decided'),
      ...unauthenticated,
      ...notPlatform,
      ...unexpected,
    },
  });
};
