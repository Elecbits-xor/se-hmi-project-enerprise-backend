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
 * OpenAPI registration for the UOM master.
 *
 * Registered TWICE, once per portal prefix, because the same router mounts on both trees — a
 * unit is org-scoped, not portal-scoped. Documenting only the customer path would leave the
 * vendor portal's Swagger view empty for a feature that genuinely answers there.
 */
const PORTALS = ['customer', 'vendor'] as const;

const orgParam = z.object({ orgId: z.string().uuid() });

/** The unit is addressed by its code, not its uuid — see uom.routes.ts for why. */
const uomParam = z.object({ orgId: z.string().uuid(), code: z.string() });

/** The errors every one of these routes can return, so each entry lists only its own. */
const commonErrors = {
  401: errorResponse('Not authenticated'),
  403: errorResponse('Not a member of the organization'),
  default: errorResponse('Unexpected error'),
};

export const registerUomDocs = (registry: OpenAPIRegistry): void => {
  for (const portal of PORTALS) {
    const base = `/${portal}/orgs/{orgId}/uoms`;
    const tags = ['Units of measure'];

    registry.registerPath({
      method: 'post',
      path: base,
      tags,
      summary: 'Define a unit of measure',
      description:
        'A unit is one of the things this org may count, weigh, measure or bill in, and the ' +
        'master is the closed set other documents draw from. `code` is NOT supplied: the ' +
        "server derives it from the name — 'Nos' becomes `uom-nos`, 'Sq. Dm' becomes " +
        '`uom-sq-dm` — and it never changes afterwards, because order lines, invoice lines ' +
        'and stock figures store that string. So the way to get a particular code is to type ' +
        'the name that produces it. Three things are unique within the org, each with its own ' +
        '409 code: the derived code (`UOM_CODE_EXISTS`, which really means two names slug the ' +
        "same — 'Nos.' after 'Nos'), the name case-insensitively (`UOM_NAME_EXISTS`), and the " +
        'symbol exactly as typed (`UOM_SYMBOL_EXISTS`). The symbol is deliberately ' +
        'case-sensitive: `m` is a metre where `M` is the mega prefix, so folding them would ' +
        'merge two different units. `category` is what decides whether two quantities are ' +
        'comparable at all — a weight and a length are never the same measurement — so it is ' +
        'required and cannot be corrected by inference later.',
      security: [{ bearerAuth: [] }],
      request: { params: orgParam, body: jsonBody(createUomSchema) },
      responses: {
        201: jsonResponse('Unit created', uomSchema),
        400: errorResponse(
          'Validation error — an unknown field, or a name with no letter or digit in it to ' +
            'build a code from',
        ),
        409: errorResponse('The code, name or symbol is already in use in this org'),
        ...commonErrors,
      },
    });

    registry.registerPath({
      method: 'get',
      path: base,
      tags,
      summary: "List the org's units of measure",
      description:
        'Ordered by NAME, not by when a unit was added: this list is a picker someone scans ' +
        'with their eyes. `search` matches the code, the name or the symbol — whichever of ' +
        'the three the person has in front of them. `category` narrows to one dimension, ' +
        'which is what a quantity field on a form should do so a weight cannot be offered ' +
        'where a length belongs. There is deliberately NO default `status` filter: a picker ' +
        'passes `status=active` to hide withdrawn units, while a screen rendering a historical ' +
        'line needs the disabled unit it names to still come back. All filters combine.\n\n' +
        'Alongside the page, `counts` summarises the master — `total`, `active`, `disabled`, and ' +
        '`categories`, the number of DISTINCT categories in use (an org holding only Nos, Kg and ' +
        'Reel reports 3, whatever the ten categories offer) — so a header can be rendered without ' +
        'a second request. These counts are narrowed by `search` and by nothing else, ' +
        'deliberately not by `status` or `category`: those are the very filters the numbers ' +
        'label, and a count narrowed by the current selection could only ever report that ' +
        'selection back. The consequence to expect: `counts.total` is every unit matching the ' +
        'search and DIFFERS from `pagination.total` whenever a status or category filter is ' +
        'applied. The page is the filtered slice; the counts are what there is to filter.',
      security: [{ bearerAuth: [] }],
      request: {
        params: orgParam,
        query: z.object({
          search: z.string().optional(),
          category: z.enum(UOM_CATEGORIES).optional(),
          status: z.enum(UOM_STATUSES).optional(),
          sort: z.enum(['asc', 'desc']).optional(),
          limit: z.number().int().optional(),
          offset: z.number().int().optional(),
        }),
      },
      responses: {
        200: jsonResponse('A page of units', uomListSchema),
        400: errorResponse('Invalid query parameters'),
        ...commonErrors,
      },
    });

    registry.registerPath({
      method: 'get',
      path: `${base}/{code}`,
      tags,
      summary: 'Get one unit of measure',
      description:
        'By code, case-insensitively — `UOM-NOS` and `uom-nos` find the same unit. A disabled ' +
        'unit still answers here: an invoice printed last March names it, and that document ' +
        'has to stay readable forever.',
      security: [{ bearerAuth: [] }],
      request: { params: uomParam },
      responses: {
        200: jsonResponse('Unit of measure', uomSchema),
        404: errorResponse('This org holds no unit with that code'),
        ...commonErrors,
      },
    });

    registry.registerPath({
      method: 'patch',
      path: `${base}/{code}`,
      tags,
      summary: 'Edit a unit, including retiring it',
      description:
        'The name IS editable — a capitalisation or spelling fix should not need a new unit — ' +
        'and the code does NOT follow it: the code is the snapshot taken at creation, and ' +
        'lines elsewhere already store it. `status: "disabled"` is retirement, and it is the ' +
        'only way a unit leaves the master; it stops NEW references while every existing one ' +
        'keeps resolving. Sending `null` for `description` clears the help line; omitting a ' +
        'field leaves it untouched. An empty body is a 400 — there is nothing to apply.',
      security: [{ bearerAuth: [] }],
      request: { params: uomParam, body: jsonBody(updateUomSchema) },
      responses: {
        200: jsonResponse('The updated unit', uomSchema),
        400: errorResponse('Validation error, an unknown field, or an empty body'),
        404: errorResponse('This org holds no unit with that code'),
        409: errorResponse('The new name or symbol is already in use in this org'),
        ...commonErrors,
      },
    });
  }
};
