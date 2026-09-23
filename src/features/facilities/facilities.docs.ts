import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { PLANT_STATUSES, WAREHOUSE_STATUSES } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import {
  createPlantSchema,
  createWarehouseSchema,
  plantListSchema,
  plantSchema,
  updatePlantSchema,
  updateWarehouseSchema,
  warehouseListSchema,
  warehouseSchema,
} from './facilities.schema.js';

/**
 * OpenAPI registration for facilities.
 *
 * Every path is registered TWICE, once per portal prefix, because the same router mounts on
 * both trees — a facility is org-scoped, not portal-scoped. Registering only the customer
 * path would leave the vendor portal's Swagger view empty for a feature that genuinely
 * answers there.
 */
const PORTALS = ['customer', 'vendor'] as const;

const orgParam = z.object({ orgId: z.string().uuid() });
const facilityParam = z.object({ orgId: z.string().uuid(), id: z.string().uuid() });

/** The errors every one of these routes can return, so each entry lists only its own. */
const commonErrors = {
  401: errorResponse('Not authenticated'),
  403: errorResponse('Not a member of the organization'),
  default: errorResponse('Unexpected error'),
};

/** Pagination and ordering, identical on both list endpoints. */
const pageQuery = {
  sort: z.enum(['asc', 'desc']).optional(),
  limit: z.number().int().optional(),
  offset: z.number().int().optional(),
};

export const registerFacilitiesDocs = (registry: OpenAPIRegistry): void => {
  for (const portal of PORTALS) {
    const base = `/${portal}/orgs/{orgId}/facilities`;
    const tags = ['Facilities'];

    registry.registerPath({
      method: 'post',
      path: `${base}/plants`,
      tags,
      summary: 'Create a site',
      description:
        "A plant is the root of the org's geography — a warehouse normally stands in one. " +
        '`name` is the only required field, because a site is often recorded during ' +
        'onboarding before its address is known or a manager has been hired. The plant code ' +
        "is NOT supplied: the server allocates it from the org's own counter (PLT-001, " +
        'PLT-002, …), returns it, and it is not editable afterwards. `timezone` is an IANA ' +
        'zone name and decides where this site\'s shift boundary and "today" fall; null ' +
        'falls back to the org default. `addressId` and `managerMembershipId` must belong to ' +
        "the caller's org — one that does not is a 404, not a 403. The address is normally a " +
        "'facility' one (where the site physically stands); a factory that is also the GST " +
        "place of business is recorded as 'registered' instead, and either is accepted here. " +
        '`note` is free text about the site — access instructions, a shutdown week — for the ' +
        'operating detail that fits in no column; it is not searched or parsed. ' +
        '`warehouseIds` takes existing buildings onto the new site in the same transaction ' +
        'that creates it, for an onboarding form that already knows both. Each must be a ' +
        'live building of this org that stands on NO site yet: one already on another plant ' +
        'is refused and not moved (409), since moving a building is what PATCH ' +
        '/warehouses/{id} is for. The response is the plant alone — read the buildings back ' +
        'with GET /warehouses?plantId=… . Nothing is created when any id is refused, so the ' +
        'call is safe to correct and repeat, and `error.details.warehouses` lists every ' +
        'rejected id with its reason (`not_found`, `disabled`, `already_on_plant`) rather ' +
        'than only the first.',
      security: [{ bearerAuth: [] }],
      request: { params: orgParam, body: jsonBody(createPlantSchema) },
      responses: {
        201: jsonResponse('Plant created', plantSchema),
        400: errorResponse(
          'Validation error — an unknown field, or an unrecognised time zone',
        ),
        404: errorResponse(
          'The referenced address, membership or warehouse is not in this org',
        ),
        409: errorResponse(
          'A named warehouse is disabled, or already belongs to another plant',
        ),
        ...commonErrors,
      },
    });

    registry.registerPath({
      method: 'get',
      path: `${base}/plants`,
      tags,
      summary: "List the org's sites",
      description:
        'Each row carries `activeWarehouseCount`, computed in SQL over live buildings only ' +
        '— the question asked of a site before it is retired. `search` matches the plant ' +
        'code or the name, since a storekeeper types whichever is in front of them. ' +
        '`status` narrows to sites in or out of service. All filters combine. Each row also ' +
        'carries its `address` joined whole (the same `Address` the address endpoints return, ' +
        'null when none is recorded), so a table of sites renders where they are without a ' +
        'request per row; `addressId` is still there, and is the field a PATCH sends.',
      security: [{ bearerAuth: [] }],
      request: {
        params: orgParam,
        query: z.object({
          search: z.string().optional(),
          status: z.enum(PLANT_STATUSES).optional(),
          ...pageQuery,
        }),
      },
      responses: {
        200: jsonResponse('A page of sites', plantListSchema),
        400: errorResponse('Invalid query parameters'),
        ...commonErrors,
      },
    });

    registry.registerPath({
      method: 'get',
      path: `${base}/plants/{id}`,
      tags,
      summary: 'Get one site',
      security: [{ bearerAuth: [] }],
      request: { params: facilityParam },
      responses: {
        200: jsonResponse('Plant', plantSchema),
        400: errorResponse('Invalid id'),
        404: errorResponse('Plant not found'),
        ...commonErrors,
      },
    });

    registry.registerPath({
      method: 'patch',
      path: `${base}/plants/{id}`,
      tags,
      summary: 'Edit a site, including retiring it',
      description:
        'The plant code is not editable — it is server-allocated and is the label a gate, a ' +
        'label and a scanner all carry. `status: "disabled"` is retirement, and it is ' +
        'accepted while buildings are still live inside: closing a site is decided before ' +
        'the last pallet leaves it. Retirement does not cascade to the buildings; what it ' +
        'stops is anything new being attached to the site afterwards. Sending `null` for ' +
        '`addressId`, `timezone`, `managerMembershipId` or `note` clears that value (a manager ' +
        'has left, an address was wrong); omitting the field leaves it untouched.',
      security: [{ bearerAuth: [] }],
      request: { params: facilityParam, body: jsonBody(updatePlantSchema) },
      responses: {
        200: jsonResponse('The updated site', plantSchema),
        400: errorResponse(
          'Validation error, invalid id, an empty body, or an attempt to edit plantCode',
        ),
        404: errorResponse(
          'Plant not found, or the referenced address or membership is not in this org',
        ),
        ...commonErrors,
      },
    });

    registry.registerPath({
      method: 'post',
      path: `${base}/warehouses`,
      tags,
      summary: 'Create a building',
      description:
        'A warehouse is a building or stores area that holds material, and the root of the ' +
        'storage grid (zone → aisle → rack → shelf → bin) inside it. `plantId` is optional: ' +
        'a 3PL, bonded or rented offsite store belongs to no site of ours and is still a ' +
        'real building. When it is given, the site must be in this org and still active — ' +
        'accepting a building into a closed site would create work somewhere already wound ' +
        'down (409). Buildings do not nest inside each other. The warehouse code is ' +
        'server-allocated (WH-001, WH-002, …) and unique per org, not per site, so a code ' +
        'read off a label on its own is never ambiguous. `addressId` is for a building not ' +
        "at its plant's gate; an offsite one is the case that must set it, having nothing to " +
        'inherit. `note` is free text about the building — "cold store, 8-18 °C", a 3PL\'s ' +
        'reference to quote on every GRN — and is not searched or parsed.',
      security: [{ bearerAuth: [] }],
      request: { params: orgParam, body: jsonBody(createWarehouseSchema) },
      responses: {
        201: jsonResponse('Warehouse created', warehouseSchema),
        400: errorResponse('Validation error — an unknown field'),
        404: errorResponse(
          'The referenced plant, address or membership is not in this org',
        ),
        409: errorResponse('That plant is disabled'),
        ...commonErrors,
      },
    });

    registry.registerPath({
      method: 'get',
      path: `${base}/warehouses`,
      tags,
      summary: "List the org's buildings",
      description:
        "`plantId` narrows to one site's buildings — what a plant page lists. `search` " +
        'matches the warehouse code or the name, and `status` narrows to buildings in or ' +
        'out of service. A row with a null `plantId` is an offsite building. All filters ' +
        'combine. Each row carries its `address` joined whole (the same `Address` the address ' +
        'endpoints return, null when none is recorded) — for an offsite building that is the ' +
        'only record of where it is, since there is no plant to inherit from.',
      security: [{ bearerAuth: [] }],
      request: {
        params: orgParam,
        query: z.object({
          search: z.string().optional(),
          status: z.enum(WAREHOUSE_STATUSES).optional(),
          plantId: z.string().uuid().optional(),
          ...pageQuery,
        }),
      },
      responses: {
        200: jsonResponse('A page of buildings', warehouseListSchema),
        400: errorResponse('Invalid query parameters'),
        ...commonErrors,
      },
    });

    registry.registerPath({
      method: 'get',
      path: `${base}/warehouses/{id}`,
      tags,
      summary: 'Get one building',
      security: [{ bearerAuth: [] }],
      request: { params: facilityParam },
      responses: {
        200: jsonResponse('Warehouse', warehouseSchema),
        400: errorResponse('Invalid id'),
        404: errorResponse('Warehouse not found'),
        ...commonErrors,
      },
    });

    registry.registerPath({
      method: 'patch',
      path: `${base}/warehouses/{id}`,
      tags,
      summary: 'Edit a building, including moving and retiring it',
      description:
        'The warehouse code is not editable. `plantId` is: a value moves the building to ' +
        'another site of this org, which must be active (409 if it is disabled), and `null` ' +
        'detaches it into an offsite building. `status: "disabled"` is retirement and does ' +
        'not cascade to the storage grid inside; what it stops is new storage being added ' +
        'to it. Sending `null` for `addressId`, `managerMembershipId` or `note` clears that ' +
        'value; omitting the field leaves it untouched. The storage grid is never moved by ' +
        'this endpoint — a bin belongs to the building it is bolted into.',
      security: [{ bearerAuth: [] }],
      request: { params: facilityParam, body: jsonBody(updateWarehouseSchema) },
      responses: {
        200: jsonResponse('The updated building', warehouseSchema),
        400: errorResponse(
          'Validation error, invalid id, an empty body, or an attempt to edit warehouseCode',
        ),
        404: errorResponse(
          'Warehouse not found, or the referenced plant, address or membership is not in this org',
        ),
        409: errorResponse('That plant is disabled'),
        ...commonErrors,
      },
    });
  }
};
