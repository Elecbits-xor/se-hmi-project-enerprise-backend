import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { UOM_CATEGORIES, UOM_STATUSES } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import {
  createUomSchema,
  uomListSchema,
  uomSchema,
  updateUomSchema,
} from './uom.schema.js';

/**
 * OpenAPI registration for the platform-wide UOM list: the neutral read every organization uses,
 * and the platform writes.
 *
 * Asking for a unit the list lacks is documented with the packaging requests it shares an endpoint
 * with — see features/catalogue-requests.
 */

const tags = ['Units of measure'];
const security = [{ bearerAuth: [] }];

/** The unit is addressed by its code, not its uuid — see uom.platform.routes.ts for why. */
const codeParam = z.object({ code: z.string() });

const listQuery = {
  search: z.string().optional(),
  category: z.enum(UOM_CATEGORIES).optional(),
  sort: z.enum(['asc', 'desc']).optional(),
  limit: z.number().int().optional(),
  offset: z.number().int().optional(),
};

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
};
