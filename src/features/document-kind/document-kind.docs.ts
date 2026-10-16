import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { DOCUMENT_KIND_STATUSES } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import {
  createDocumentKindSchema,
  documentKindListSchema,
  documentKindSchema,
  updateDocumentKindSchema,
} from './document-kind.schema.js';

/**
 * OpenAPI registration for the platform-wide document kinds: one neutral read every organization
 * uses, and the platform writes.
 */

const tags = ['Document kinds'];
const security = [{ bearerAuth: [] }];

const codeParam = z.object({ code: z.string() });
const listQuery = {
  search: z.string().optional(),
  limit: z.number().int().optional(),
  offset: z.number().int().optional(),
};

const unauthenticated = { 401: errorResponse('Not authenticated') };
const notPlatform = { 403: errorResponse('No platform access') };
const unexpected = { default: errorResponse('Unexpected error') };

const WHAT_IT_IS =
  '**A document kind says what a file IS to a person** — a BOM, a KYC paper, a certification — ' +
  'so every organization labels its files from one list and the Documents screens can filter on ' +
  'it.\n\n' +
  '`code` is derived from the name (`Test report` → `test_report`) and never changes: a file ' +
  'stores it in `kind`, which is what `GET …/documents?kind=` matches, and freezes ' +
  '`{ id, code, name }` beside it in `kindSnapshot`, so a withdrawn kind still reads the same on ' +
  'every file labelled with it.';

export const registerDocumentKindDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: '/document-kinds',
    tags,
    summary: 'List the document kinds',
    description:
      'Every organization reads the same list, from either portal; any signed-in user may read ' +
      'it. Withdrawn kinds are not returned. Ordered by name; `search` matches the name or the ' +
      'code.\n\n' +
      WHAT_IT_IS,
    security,
    request: { query: z.object(listQuery) },
    responses: {
      200: jsonResponse('The kinds in service', documentKindListSchema),
      400: errorResponse('Invalid query parameters'),
      ...unauthenticated,
      ...unexpected,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/platform/document-kinds',
    tags,
    summary: 'List every kind, withdrawn ones included',
    description:
      'The platform’s view. Unlike the neutral list, withdrawn kinds are included and `status` ' +
      'filters on them.',
    security,
    request: {
      query: z.object({
        ...listQuery,
        status: z.enum(DOCUMENT_KIND_STATUSES).optional(),
      }),
    },
    responses: {
      200: jsonResponse('A page of kinds', documentKindListSchema),
      400: errorResponse('Invalid query parameters'),
      ...unauthenticated,
      ...notPlatform,
      ...unexpected,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/platform/document-kinds',
    tags,
    summary: 'Add a kind',
    description:
      '`code` is NOT supplied: it is derived from the name and never changes afterwards. Adding ' +
      'a kind that already exists is `409 DOCUMENT_KIND_EXISTS`.\n\n' +
      WHAT_IT_IS,
    security,
    request: { body: jsonBody(createDocumentKindSchema) },
    responses: {
      201: jsonResponse('Kind added', documentKindSchema),
      400: errorResponse(
        'Validation error — an unknown field, or a name with no letter or digit in it',
      ),
      409: errorResponse('That kind already exists'),
      ...unauthenticated,
      ...notPlatform,
      ...unexpected,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/platform/document-kinds/{code}',
    tags,
    summary: 'Correct a kind’s help line, or withdraw it',
    description:
      'By code, case-insensitively.\n\n' +
      '**`name` is refused** as an unknown field, and so is `code`: files are filtered by the ' +
      'code and the code comes from the name, so a rename would either move the code under them ' +
      'or leave the two disagreeing. A kind that is wrong is withdrawn, and a right one added.\n\n' +
      '`status: "disabled"` withdraws a kind — there is no delete; it stops NEW labels while every ' +
      'labelled file keeps reading the same, and `status: "active"` brings it back. Sending ' +
      '`null` for `description` clears it; omitting a field leaves it untouched. An empty body is ' +
      'a 400.',
    security,
    request: { params: codeParam, body: jsonBody(updateDocumentKindSchema) },
    responses: {
      200: jsonResponse('The updated kind', documentKindSchema),
      400: errorResponse(
        'Validation error, an unknown field (including `name`), or an empty body',
      ),
      404: errorResponse('No kind has that code'),
      ...unauthenticated,
      ...notPlatform,
      ...unexpected,
    },
  });
};
