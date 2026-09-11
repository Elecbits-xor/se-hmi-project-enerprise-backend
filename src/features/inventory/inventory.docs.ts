import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { COMPONENT_PACKAGING_TYPES } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import {
  createInventoryItemSchema,
  createPackagingSchema,
  inventoryEventListSchema,
  inventoryItemSchema,
  inventoryListSchema,
  inventoryPackagingSchema,
  updateInventoryItemSchema,
  updatePackagingSchema,
} from './inventory.schema.js';

/**
 * OpenAPI registration for inventory.
 *
 * Every path is registered TWICE, once per portal prefix, because the same router mounts
 * on both trees — inventory is org-scoped, not portal-scoped. Registering only the
 * customer path would leave the vendor portal's Swagger view empty for a feature that
 * genuinely answers there.
 */
const PORTALS = ['customer', 'vendor'] as const;

const orgParam = z.object({ orgId: z.string().uuid() });
const itemParam = z.object({ orgId: z.string().uuid(), id: z.string().uuid() });
const packagingParam = z.object({
  orgId: z.string().uuid(),
  itemId: z.string().uuid(),
  packagingId: z.string().uuid(),
});

/** The errors every one of these routes can return, so each entry lists only its own. */
const commonErrors = {
  401: errorResponse('Not authenticated'),
  403: errorResponse('Not a member of the organization'),
  default: errorResponse('Unexpected error'),
};

export const registerInventoryDocs = (registry: OpenAPIRegistry): void => {
  for (const portal of PORTALS) {
    const base = `/${portal}/orgs/{orgId}/inventory`;
    const tags = ['Inventory'];

    registry.registerPath({
      method: 'post',
      path: `${base}/items`,
      tags,
      summary: "Add a part to the org's inventory",
      description:
        'Creates the part and its packaging forms in one transaction. At least one form ' +
        'is required — stock and price live on the forms, so a part without one holds ' +
        'nothing at no price. The internal part number is NOT supplied — the server allocates it ' +
        "from the org's own gap-free counter (IPN-000001, IPN-000002, …) and returns it, " +
        'and it is not editable afterwards. The global component catalog is consulted by MPN and ' +
        'linked when it knows the part, so the row inherits its datasheet and ' +
        'classification; a part the catalog has never seen is still accepted, with a ' +
        'null link.',
      security: [{ bearerAuth: [] }],
      request: { params: orgParam, body: jsonBody(createInventoryItemSchema) },
      responses: {
        201: jsonResponse('Inventory item created', inventoryItemSchema),
        400: errorResponse(
          'Validation error — an unknown field, or unordered price breaks',
        ),
        409: errorResponse('This org already stocks that MPN'),
        ...commonErrors,
      },
    });

    registry.registerPath({
      method: 'get',
      path: `${base}/items`,
      tags,
      summary: "List the org's inventory",
      description:
        'Each row carries `totalStock` (summed across every packaging form) and ' +
        '`packagingCount`, both computed in SQL. `search` matches MPN, internal part ' +
        'number or description; `inStock=true` narrows to parts with at least one form ' +
        'actually holding something; `packaging` to parts held in that form at all; ' +
        '`lowStock=true` to parts with any form below its own MOQ — the reorder list ' +
        '(forms with no MOQ declared have no threshold, so they never count as low). ' +
        'All filters combine.',
      security: [{ bearerAuth: [] }],
      request: {
        params: orgParam,
        query: z.object({
          search: z.string().optional(),
          inStock: z.enum(['true', 'false']).optional(),
          packaging: z.enum(COMPONENT_PACKAGING_TYPES).optional(),
          lowStock: z.enum(['true', 'false']).optional(),
          sort: z.enum(['asc', 'desc']).optional(),
          limit: z.number().int().optional(),
          offset: z.number().int().optional(),
        }),
      },
      responses: {
        200: jsonResponse('A page of inventory items', inventoryListSchema),
        400: errorResponse('Invalid query parameters'),
        ...commonErrors,
      },
    });

    registry.registerPath({
      method: 'get',
      path: `${base}/items/{id}`,
      tags,
      summary: 'Get one part with its packaging forms',
      security: [{ bearerAuth: [] }],
      request: { params: itemParam },
      responses: {
        200: jsonResponse('Inventory item', inventoryItemSchema),
        400: errorResponse('Invalid id'),
        404: errorResponse('Inventory item not found'),
        ...commonErrors,
      },
    });

    registry.registerPath({
      method: 'patch',
      path: `${base}/items/{id}`,
      tags,
      summary: "Edit a part's descriptive fields",
      description:
        'Manufacturer, description and location only. Neither identifier is editable: ' +
        "the internal part number is server-allocated from the org's gap-free counter, " +
        'and the MPN is the key the catalog link and the automatic-receipt match both ' +
        'resolve from — changing it would repoint an existing stock history at a ' +
        'different physical part. Sending either is a 400.',
      security: [{ bearerAuth: [] }],
      request: { params: itemParam, body: jsonBody(updateInventoryItemSchema) },
      responses: {
        200: jsonResponse('The updated item', inventoryItemSchema),
        400: errorResponse(
          'Validation error, invalid id, an empty body, or an attempt to edit mpn / internalPartNumber',
        ),
        404: errorResponse('Inventory item not found'),
        ...commonErrors,
      },
    });

    registry.registerPath({
      method: 'get',
      path: `${base}/items/{id}/events`,
      tags,
      summary: "A part's history, newest first",
      description:
        'The append-only record of how this stock got here. `actor` is null for entries ' +
        'the system wrote with no human author (the automatic path) — that field alone ' +
        'distinguishes a manual entry from an automatic one. `details` shape follows ' +
        '`eventType`: the two events that create or destroy a packaging form carry its ' +
        'full terms (price ladder included, since the table only holds the current one), ' +
        'and `packaging_updated` carries `changed.<field>: { from, to }` for every field ' +
        'the request sent, with `stock` always present.',
      security: [{ bearerAuth: [] }],
      request: {
        params: itemParam,
        query: z.object({
          limit: z.number().int().optional(),
          offset: z.number().int().optional(),
        }),
      },
      responses: {
        200: jsonResponse('A page of history entries', inventoryEventListSchema),
        400: errorResponse('Invalid id or query parameters'),
        404: errorResponse('Inventory item not found'),
        ...commonErrors,
      },
    });

    registry.registerPath({
      method: 'post',
      path: `${base}/items/{itemId}/packagings`,
      tags,
      summary: 'Add a packaging form to a part',
      description:
        'Stock and pricing live here, not on the part: the same MPN on cut tape and on a ' +
        'reel is two piles at two prices. `priceBreaks` must ascend by qty.',
      security: [{ bearerAuth: [] }],
      request: {
        params: z.object({ orgId: z.string().uuid(), itemId: z.string().uuid() }),
        body: jsonBody(createPackagingSchema),
      },
      responses: {
        201: jsonResponse('The created packaging form', inventoryPackagingSchema),
        400: errorResponse('Validation error, invalid id, or unordered price breaks'),
        404: errorResponse('Inventory item not found'),
        409: errorResponse('That packaging form already exists for this part'),
        ...commonErrors,
      },
    });

    registry.registerPath({
      method: 'patch',
      path: `${base}/items/{itemId}/packagings/{packagingId}`,
      tags,
      summary: "Update a form's stock and/or pricing",
      description:
        'The row is locked for the duration, so two concurrent stock corrections are ' +
        'applied in sequence and each history entry\'s "from" value is genuinely what ' +
        'the previous one left.',
      security: [{ bearerAuth: [] }],
      request: { params: packagingParam, body: jsonBody(updatePackagingSchema) },
      responses: {
        200: jsonResponse('The updated packaging form', inventoryPackagingSchema),
        400: errorResponse('Validation error, invalid id, or an empty body'),
        404: errorResponse('Packaging not found'),
        409: errorResponse('That packaging form already exists for this part'),
        ...commonErrors,
      },
    });

    registry.registerPath({
      method: 'delete',
      path: `${base}/items/{itemId}/packagings/{packagingId}`,
      tags,
      summary: 'Remove a packaging form',
      description:
        'The stock it held is recorded in the history entry, so the units do not vanish ' +
        'from the totals with nothing explaining it.',
      security: [{ bearerAuth: [] }],
      request: { params: packagingParam },
      responses: {
        204: { description: 'Removed' },
        400: errorResponse('Invalid id'),
        404: errorResponse('Packaging not found'),
        ...commonErrors,
      },
    });
  }
};
