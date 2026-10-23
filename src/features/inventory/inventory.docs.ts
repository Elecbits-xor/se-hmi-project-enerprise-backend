import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  createInventoryItemSchema,
  createPackagingSchema,
  inventoryItemSchema,
  inventoryListSchema,
  inventoryPackagingSchema,
  mpnLookupQuerySchema,
  mpnLookupSchema,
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
        "from the org's own gap-free counter, one per org across every kind: the org's two " +
        'letters, the family and seven digits — EL-Res-0000001 for a component (its ' +
        '`specs.category`), EL-PCB-0000002 for a board, EL-ENC-0000003 for an enclosure — and ' +
        "returns it. A component's `specs.category` is the code of an active component " +
        'category the organization can see (a shared default such as Res, Cap, IC, or one of ' +
        'its own; see material categories), else **422** `INVENTORY_CATEGORY_UNKNOWN`. Left ' +
        "out, it is the category the MPN's distributor category maps to, else `Oth`. " +
        'An MPN the global component catalog does not know yet is looked up at the ' +
        'distributors (at most 15 seconds; past that the part is saved without the answer), ' +
        'and the part is linked to the catalog entry, so the row inherits its datasheet and ' +
        'classification; a part no distributor knows is still accepted, with a null link. ' +
        '`GET /mpn-lookup` previews all of this before saving.\n\n' +
        '`openingStock` books stock the org already holds, as `available` on the storage bins ' +
        'named, posted as an `opening_balance` in the same transaction: a refused bin rolls the ' +
        'part back too. A line without `lotCode` lands in a lot named `OPEN-<yyyymmdd>`. Sending ' +
        'it needs `stock:adjust` on top of create, because it puts material on the books with ' +
        'no PO, GRN or inspection behind it.',
      security: [{ bearerAuth: [] }],
      request: { params: orgParam, body: jsonBody(createInventoryItemSchema) },
      responses: {
        201: jsonResponse('Inventory item created', inventoryItemSchema),
        400: errorResponse(
          'Validation error — an unknown field, or unordered price breaks',
        ),
        404: errorResponse('An opening-stock bin was not found'),
        409: errorResponse(
          'This org already stocks that MPN, or an opening-stock bin refuses the part ' +
            '(not a mixed bin, out of service, or the wrong ESD or temperature zone)',
        ),
        422: errorResponse(
          'An opening-stock bin is a receiving, hold or scrap bin ' +
            '(OPENING_STOCK_BIN_NOT_STORAGE), or a lot code was given for a part that is not ' +
            'lot-tracked',
        ),
        ...commonErrors,
      },
    });

    registry.registerPath({
      method: 'get',
      path: `${base}/items`,
      tags,
      summary: "List the org's inventory",
      description:
        'Each row carries `totalStock` — ON HAND, summed from the stock positions the ledger ' +
        'projects, so it includes quarantined, rejected and expired material and is not editable ' +
        'anywhere. `usableQty` is what could ship (quality-cleared, in date, unblocked, not ' +
        'free-issue), `reservedQty` what stock reservations hold for projects, and `freeQty` the ' +
        'difference. `packagingCount` is the number of orderable forms. `search` matches MPN, ' +
        'internal part number, name or description; `inStock=true` narrows to parts with at ' +
        'least one position actually holding something; `packagingId` to parts offered in that ' +
        'form; `lowStock=true` to parts whose on-hand is below the smallest MOQ any of their ' +
        'forms declares — the reorder list (a form with no MOQ has no threshold, so it never ' +
        'counts as low); `category` to components of one material category, by code (other ' +
        'item types have none, so they drop out); `reserved=true` to parts some project holds ' +
        'stock of. All filters combine.',
      security: [{ bearerAuth: [] }],
      request: {
        params: orgParam,
        query: z.object({
          search: z.string().optional(),
          inStock: z.enum(['true', 'false']).optional(),
          packagingId: z.string().uuid().optional(),
          lowStock: z.enum(['true', 'false']).optional(),
          reserved: z.enum(['true', 'false']).optional(),
          category: z.string().optional(),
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
      path: `${base}/mpn-lookup`,
      tags,
      summary: 'Preview what adding a part with this MPN would do',
      description:
        'For the add-part form, before saving. Says whether the org already holds the MPN ' +
        '(`existingItem`: adding it again would be a **409**), the catalog part the ' +
        'distributors know it as (`part`, null when none does), the distributor category with ' +
        'its full path, and the material category the part would be filed under when none is ' +
        'picked (`category`, `Oth` at worst). Uses the same lookup and filing rule as create, ' +
        'so the preview and the save agree. An MPN the catalog lacks is looked up at the ' +
        'distributors, which writes it to the shared catalog; `timedOut` means they did not ' +
        'answer within 15 seconds and a later lookup may still find it. An MPN the org ' +
        'already holds is not sent to the distributors. Needs `inventory-item:create`.',
      security: [{ bearerAuth: [] }],
      request: { params: orgParam, query: mpnLookupQuerySchema },
      responses: {
        200: jsonResponse('What adding this MPN would do', mpnLookupSchema),
        400: errorResponse('Missing or too long `mpn`'),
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
      summary: "Edit a part's details, storage policy and specs",
      description:
        'Descriptive fields, shelf life, MSL level, RoHS, HSN, storage temperature range, the ' +
        'inspection / ESD / stockable flags, and `specs` as a merge patch (a key sets it, ' +
        '`null` removes it, an absent key is kept; the result is validated against the item ' +
        "type's shape). Cross-field rules are checked against the stored row merged with the " +
        'patch; turning shelf life off clears its duration and receipt minimum. ' +
        'Not editable: the internal part number (server-allocated), the MPN (the key the ' +
        'catalog link and receipt matching resolve from — it may be sent only unchanged), and ' +
        "the base unit (every stored quantity is denominated in it). A component's " +
        '`specs.category` cannot be removed, and is fixed once set except from `Oth`: moving a ' +
        'part out of `Oth` also moves the family in its code (EL-Oth-0000012 -> ' +
        'EL-Dio-0000012; the number never changes). `trackingMethod` may ' +
        'change only while the item has no stock history.',
      security: [{ bearerAuth: [] }],
      request: { params: itemParam, body: jsonBody(updateInventoryItemSchema) },
      responses: {
        200: jsonResponse('The updated item', inventoryItemSchema),
        400: errorResponse(
          'Validation error, invalid id, an empty body, or specs that do not fit the item type',
        ),
        404: errorResponse('Inventory item or MSL level not found'),
        409: errorResponse('Tracking method change on an item with stock history'),
        422: errorResponse(
          'Incoherent policy (shelf life, receipt minimum, temperature range), an inactive MSL ' +
            'level, a changed MPN, or a removed or locked category',
        ),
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
