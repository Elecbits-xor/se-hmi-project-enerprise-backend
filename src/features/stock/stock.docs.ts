import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { LOT_KINDS, QUALITY_STATES } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import {
  addStockSchema,
  adjustStockSchema,
  pendingPutawayListSchema,
  putawayResultSchema,
  putawaySchema,
  stockMovementListSchema,
  stockAddResultSchema,
  stockAdjustmentResultSchema,
  stockPositionListSchema,
} from './stock.schema.js';

/**
 * OpenAPI registration for stock.
 *
 * Every path is registered TWICE, once per portal prefix, because the same router mounts on both
 * trees — what a company physically holds is org-scoped, not portal-scoped.
 */
const PORTALS = ['customer', 'vendor'] as const;

const orgParam = z.object({ orgId: z.string().uuid() });

const commonErrors = {
  401: errorResponse('Not authenticated'),
  403: errorResponse('Not a member of the organization, or missing permission'),
  default: errorResponse('Unexpected error'),
};

export const registerStockDocs = (registry: OpenAPIRegistry): void => {
  for (const portal of PORTALS) {
    const base = `/${portal}/orgs/{orgId}/stock`;
    const tags = ['Stock'];

    registry.registerPath({
      method: 'get',
      path: `${base}/putaway/pending`,
      tags,
      summary: 'What is waiting to be put away',
      description:
        'Material sitting in a receiving bin — where a GRN posts it and where the IQC release ' +
        "leaves it. Each row carries the item, its lot and the lot's expiry, so the operator " +
        'can choose a destination without a second lookup. Positions that have reached zero are ' +
        'excluded: a zeroed row is kept for its ageing history and is not work to do.',
      security: [{ bearerAuth: [] }],
      request: {
        params: orgParam,
        query: z.object({
          warehouseId: z.string().uuid().optional(),
          iqcTaskId: z.string().uuid().optional(),
        }),
      },
      responses: {
        200: jsonResponse('Pending put-away', pendingPutawayListSchema),
        ...commonErrors,
      },
    });

    registry.registerPath({
      method: 'post',
      path: `${base}/putaway`,
      tags,
      summary: 'Move received material onto a shelf',
      description:
        'Posts one transaction whose legs net to zero — out of the receiving bin, into the ' +
        'destinations. A SPLIT across bins is allowed because 5,000 pieces rarely fit one slot, ' +
        'and all placements post together: if any of them breaks a rule the whole move is ' +
        'refused rather than leaving part of a reel somewhere it should not be.\\n\\n' +
        "Each destination is validated against the item's own policy — a bin that already holds " +
        'another item and is not a mixed bin, a zone that is not ESD-protected for an ' +
        "ESD-sensitive part, or a zone outside the item's storage temperature band are all " +
        "refused. `quantity` is an INTEGER in the item's base unit (mm for wire, grams for " +
        'paste); a quantity in any other unit is refused rather than converted.',
      security: [{ bearerAuth: [] }],
      request: { params: orgParam, body: jsonBody(putawaySchema) },
      responses: {
        200: jsonResponse('Put away, with the affected positions', putawayResultSchema),
        400: errorResponse(
          'Validation error — a destination repeated, or equal to the source',
        ),
        404: errorResponse('Item, lot or bin not found'),
        409: errorResponse(
          'Refused: not enough on hand, the bin is not a mixed bin, the zone does not suit the ' +
            "item, or a destination's category rule does not take it (BIN_CATEGORY_MISMATCH; send " +
            'allowCategoryMismatch: true to put it there anyway)',
        ),
        422: errorResponse(
          'A lot is required for this item, or the quantity is not a whole base unit',
        ),
        ...commonErrors,
      },
    });

    registry.registerPath({
      method: 'post',
      path: `${base}/adjust`,
      tags,
      summary: 'Correct one position to a physical count',
      description:
        'Send the COUNTED quantity of one position, not a difference: the service posts the ' +
        'gap as an `adjustment_gain` or `adjustment_loss`. Only the quantity changes; the bin, ' +
        "lot and quality state stay the position's own, so rejected material cannot become " +
        'available this way.\n\n' +
        '`systemQuantity` is the figure the operator saw when they counted. If the position has ' +
        'moved since, the call is refused with `STOCK_POSITION_CHANGED` rather than applying a ' +
        'count made against an old number. `reason` and `note` are optional; when sent they are ' +
        'kept on the posting. Needs `stock:adjust`, which standard access does not include.',
      security: [{ bearerAuth: [] }],
      request: { params: orgParam, body: jsonBody(adjustStockSchema) },
      responses: {
        200: jsonResponse(
          'Adjusted, with the position as it now stands',
          stockAdjustmentResultSchema,
        ),
        400: errorResponse('Validation error, or the count equals the system quantity'),
        404: errorResponse('Position not found (STOCK_POSITION_NOT_FOUND)'),
        409: errorResponse(
          'The position changed since it was counted (STOCK_POSITION_CHANGED), the lot is ' +
            'blocked, or the bin is out of service',
        ),
        ...commonErrors,
      },
    });

    registry.registerPath({
      method: 'post',
      path: `${base}/add`,
      tags,
      summary: 'Put stock of an existing part on a bin by hand',
      description:
        'For material found on the shelves, or a part whose stock was never booked. Each line ' +
        'lands as `available` on the storage bin named; a receiving, hold or scrap bin is ' +
        'refused. A line without `lotCode` joins a lot named `ADD-<yyyymmdd>`, and naming an ' +
        'existing lot code adds to that lot.\n\n' +
        'A part with no stock history at all gets its `opening_balance` this way; after that the ' +
        'posting is an `adjustment_gain`. All lines post in one transaction. `reason` and `note` ' +
        'are optional; when sent they are kept on the posting. Needs `stock:adjust`.',
      security: [{ bearerAuth: [] }],
      request: { params: orgParam, body: jsonBody(addStockSchema) },
      responses: {
        200: jsonResponse('Added, with every position of the part', stockAddResultSchema),
        400: errorResponse('Validation error'),
        404: errorResponse('Item or bin not found'),
        409: errorResponse(
          'A bin refuses the part (not a mixed bin, out of service, or the wrong ESD or ' +
            'temperature zone), or the lot is blocked',
        ),
        422: errorResponse(
          'A bin is a receiving, hold or scrap bin (OPENING_STOCK_BIN_NOT_STORAGE), or a lot ' +
            'code was given for a part that is not lot-tracked',
        ),
        ...commonErrors,
      },
    });

    registry.registerPath({
      method: 'get',
      path: `${base}/movements`,
      tags,
      summary: 'Ledger for one part',
      description:
        'Every signed movement of one material, newest first. A put-away is two rows: a ' +
        'negative quantity leaving the source bin and a positive quantity entering the ' +
        "destination. `balanceAfter` is that position's balance after the leg, not the " +
        "part's total. Paged by transaction: `limit`, `offset` and `pagination.total` count " +
        'postings, and every leg of a posting on the page is returned with it.',
      security: [{ bearerAuth: [] }],
      request: {
        params: orgParam,
        query: z.object({
          materialId: z.string().uuid(),
          limit: z.number().int().optional(),
          offset: z.number().int().optional(),
        }),
      },
      responses: {
        200: jsonResponse('A page of ledger rows', stockMovementListSchema),
        400: errorResponse('materialId is required'),
        ...commonErrors,
      },
    });

    registry.registerPath({
      method: 'get',
      path: `${base}/positions`,
      tags,
      summary: 'Where stock is',
      description:
        'One row per distinct place-and-state a quantity sits in — the grain is item, bin, lot ' +
        'and quality state. Accepting 1,980 of 2,000 therefore shows as TWO rows, 1,980 ' +
        '`available` and 20 `rejected`, rather than one number with a deduction applied.\\n\\n' +
        '`quantity` is ON HAND: physical, including quarantined, rejected and expired ' +
        'material. It is not a figure anything may be issued against — there is deliberately no ' +
        'field named `available` in this API. Every filter is optional and they combine; ' +
        '`includeEmpty=true` also returns positions that have just reached zero, which a ' +
        'reconciliation wants to see and a picking screen does not.\n\n' +
        '`lotKind` is ownership. `free_issue` is the FREE-ISSUE REGISTER: material the customer ' +
        'sent for their own project, which we hold but do not own — it must not be sold, valued ' +
        'as ours, or issued to a different project. Filtering on it excludes positions with no ' +
        'lot, which is correct: stock with no lot is ours.',
      security: [{ bearerAuth: [] }],
      request: {
        params: orgParam,
        query: z.object({
          materialId: z.string().uuid().optional(),
          binId: z.string().uuid().optional(),
          warehouseId: z.string().uuid().optional(),
          lotId: z.string().uuid().optional(),
          qualityState: z.enum(QUALITY_STATES).optional(),
          iqcTaskId: z.string().uuid().optional(),
          lotKind: z.enum(LOT_KINDS).optional(),
          includeEmpty: z.enum(['true', 'false']).optional(),
        }),
      },
      responses: {
        200: jsonResponse('Stock positions', stockPositionListSchema),
        ...commonErrors,
      },
    });
  }
};
