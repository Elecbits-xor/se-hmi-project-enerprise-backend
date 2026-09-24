import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { MSL_LEVEL_STATUSES } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import {
  createMslLevelSchema,
  mslLevelListSchema,
  mslLevelSchema,
  updateMslLevelSchema,
} from './msl.schema.js';

/**
 * OpenAPI registration for the platform-wide MSL list: one neutral read every organization uses,
 * and the platform writes.
 */

const tags = ['Moisture sensitivity'];
const security = [{ bearerAuth: [] }];

const codeParam = z.object({ code: z.string() });
const pageQuery = {
  limit: z.number().int().optional(),
  offset: z.number().int().optional(),
};

const unauthenticated = { 401: errorResponse('Not authenticated') };
const notPlatform = { 403: errorResponse('No platform access') };
const unexpected = { default: errorResponse('Unexpected error') };

const WHAT_IT_IS =
  '**A moisture sensitivity level says how long a part may sit on the factory floor once its dry ' +
  'bag is opened, before it has to be baked.** The set is not ours: J-STD-020 classifies a part ' +
  'and J-STD-033 gives the floor life, so this is a published standard, seeded and read — not a ' +
  'vocabulary each company invents.\n\n' +
  '`code` is derived from the name (`MSL 5A` → `msl-5a`) and never changes: a component resolves ' +
  'through it. `floorLife` is the text the standard gives (`168 hours (7 days)`, `Unlimited`, or ' +
  'the bake instruction for MSL 6).';

export const registerMslDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: '/msl-levels',
    tags,
    summary: 'List the moisture sensitivity levels',
    description:
      'Every organization reads the same list, from either portal; any signed-in user may read ' +
      'it. Withdrawn levels are not returned — a component classified at one still resolves it ' +
      'through its own record.\n\n' +
      'There is no single-level endpoint and no request flow: nine rows, each carrying every ' +
      'field, and the set comes from a standard rather than from anyone asking.\n\n' +
      WHAT_IT_IS,
    security,
    request: { query: z.object(pageQuery) },
    responses: {
      200: jsonResponse('The levels in service', mslLevelListSchema),
      400: errorResponse('Invalid query parameters'),
      ...unauthenticated,
      ...unexpected,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/platform/msl-levels',
    tags,
    summary: 'List every level, withdrawn ones included',
    description:
      'The platform’s view. Unlike the neutral list, withdrawn levels are included and `status` ' +
      'filters on them. Ordered by code, which is the order the standard lists them in.',
    security,
    request: {
      query: z.object({ ...pageQuery, status: z.enum(MSL_LEVEL_STATUSES).optional() }),
    },
    responses: {
      200: jsonResponse('A page of levels', mslLevelListSchema),
      400: errorResponse('Invalid query parameters'),
      ...unauthenticated,
      ...notPlatform,
      ...unexpected,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/platform/msl-levels',
    tags,
    summary: 'Add a level',
    description:
      '**Rare by design.** The nine levels ship in the seed, so this exists for the day the ' +
      'standard gains one — not to correct a typo, which is what the PATCH is for.\n\n' +
      '`code` is NOT supplied: it is derived from the name and never changes afterwards. Adding a ' +
      'level that already exists is `409 MSL_LEVEL_EXISTS`.\n\n' +
      WHAT_IT_IS,
    security,
    request: { body: jsonBody(createMslLevelSchema) },
    responses: {
      201: jsonResponse('Level added', mslLevelSchema),
      400: errorResponse(
        'Validation error — an unknown field, or a name with no letter or digit in it',
      ),
      409: errorResponse('That level already exists'),
      ...unauthenticated,
      ...notPlatform,
      ...unexpected,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/platform/msl-levels/{code}',
    tags,
    summary: 'Correct a level’s wording, or withdraw it',
    description:
      'By code, case-insensitively — `MSL-3` and `msl-3` are the same level.\n\n' +
      '**`name` is refused** as an unknown field, and so is `code`: components resolve through ' +
      'the code and the code comes from the name, so a rename would either move the code under ' +
      'them or leave the two disagreeing. A level that is wrong is withdrawn, and a right one ' +
      'added.\n\n' +
      'What can be corrected is `floorLife` and `description`. `status: "disabled"` withdraws a ' +
      'level — there is no delete; it stops NEW classifications while every existing one keeps ' +
      'resolving, and `status: "active"` brings it back. Sending `null` for `description` clears ' +
      'it; omitting a field leaves it untouched. An empty body is a 400.',
    security,
    request: { params: codeParam, body: jsonBody(updateMslLevelSchema) },
    responses: {
      200: jsonResponse('The updated level', mslLevelSchema),
      400: errorResponse(
        'Validation error, an unknown field (including `name`), or an empty body',
      ),
      404: errorResponse('No level has that code'),
      ...unauthenticated,
      ...notPlatform,
      ...unexpected,
    },
  });
};
