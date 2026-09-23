import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { PACKAGING_STATUSES } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import {
  createPackagingSchema,
  packagingListSchema,
  packagingSchema,
  updatePackagingSchema,
} from './packaging.schema.js';

/**
 * OpenAPI registration for the platform-wide packaging list: one neutral read that every
 * organization uses, and the platform writes.
 */

const tags = ['Packaging'];
const security = [{ bearerAuth: [] }];

const codeParam = z.object({ code: z.string() });

const listQuery = {
  search: z.string().optional(),
  sort: z.enum(['asc', 'desc']).optional(),
  limit: z.number().int().optional(),
  offset: z.number().int().optional(),
};

const unauthenticated = { 401: errorResponse('Not authenticated') };
const notPlatform = { 403: errorResponse('No platform access') };
const unexpected = { default: errorResponse('Unexpected error') };

const NOT_A_UNIT =
  '**A packaging is not a unit.** A kilogram is a fixed amount; a box is a container whose ' +
  'contents vary — one holds 100 pieces, the next 50. So a quantity is counted in a UNIT and the ' +
  'packaging travels beside it: `10000 pcs on 2 reels`, never `2 reel`. Never bind a quantity ' +
  'field to this list; see `GET /uoms` for the units.';

export const registerPackagingDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: '/packagings',
    tags,
    summary: 'List the packagings',
    description:
      '**One list for the whole platform** — every organization, from either portal, reads the ' +
      'same forms material arrives in: reel, tray, tube, bag, box, strip. Any signed-in user may ' +
      'read it.\n\n' +
      '**Active forms only.** This is what an organization picks from, and a retired form is not ' +
      'pickable; a document that names one returns it with the document.\n\n' +
      'There is no single-packaging endpoint: each row carries every field, so look one up in the ' +
      'list. An organization cannot create, edit or even request a form — the set is small and ' +
      'closed, so a genuinely missing one is added by the platform.\n\n' +
      NOT_A_UNIT,
    security,
    request: { query: z.object(listQuery) },
    responses: {
      200: jsonResponse('A page of active packagings', packagingListSchema),
      400: errorResponse('Invalid query parameters'),
      ...unauthenticated,
      ...unexpected,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/platform/packagings',
    tags,
    summary: 'List every packaging, disabled included',
    description:
      'The platform’s view. Unlike the neutral list, disabled forms are included and `status` ' +
      'filters on them. Ordered by name; the default page is the whole list.',
    security,
    request: {
      query: z.object({ ...listQuery, status: z.enum(PACKAGING_STATUSES).optional() }),
    },
    responses: {
      200: jsonResponse('A page of packagings', packagingListSchema),
      400: errorResponse('Invalid query parameters'),
      ...unauthenticated,
      ...notPlatform,
      ...unexpected,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/platform/packagings',
    tags,
    summary: 'Create a packaging',
    description:
      'Only `name` is required. `code` is NOT supplied: the server derives it — `Cut Tape` ' +
      'becomes `pkg-cut-tape` — and it never changes afterwards, because other rows will name it. ' +
      '`symbol` defaults to the name lower-cased (`cut tape`), which is what a screen prints in ' +
      'running text; send one only to override that.\n\n' +
      'Three things are unique, each with its own 409 code: the derived code ' +
      '(`PACKAGING_CODE_EXISTS`, which really means two names slug alike), the name ' +
      'case-insensitively (`PACKAGING_NAME_EXISTS`), and the symbol case-insensitively ' +
      '(`PACKAGING_SYMBOL_EXISTS`) — two rows printing `box` make "2 box" ambiguous.\n\n' +
      NOT_A_UNIT,
    security,
    request: { body: jsonBody(createPackagingSchema) },
    responses: {
      201: jsonResponse('Packaging created', packagingSchema),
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
    path: '/platform/packagings/{code}',
    tags,
    summary: 'Edit a packaging, including disabling and re-enabling it',
    description:
      'By code, case-insensitively — `PKG-REEL` and `pkg-reel` are the same form. `name`, ' +
      '`symbol` and `description` are editable; the code does NOT follow a rename, and neither ' +
      'does the symbol — it is printed on screens, so it changes only when you send it.\n\n' +
      '`status: "disabled"` retires a form — there is no delete. It stops NEW references while ' +
      'every existing one keeps resolving; `status: "active"` brings it back. Sending `null` for ' +
      '`description` clears it; omitting a field leaves it untouched. An empty body is a 400.',
    security,
    request: { params: codeParam, body: jsonBody(updatePackagingSchema) },
    responses: {
      200: jsonResponse('The updated packaging', packagingSchema),
      400: errorResponse('Validation error, an unknown field, or an empty body'),
      404: errorResponse('No packaging has that code'),
      409: errorResponse('The new name or symbol is already in use'),
      ...unauthenticated,
      ...notPlatform,
      ...unexpected,
    },
  });
};
