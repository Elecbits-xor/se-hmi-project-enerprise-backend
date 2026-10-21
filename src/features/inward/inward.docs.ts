import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  addInwardLineSchema,
  createInwardDiscrepancySchema,
  createInwardFromOrderSchema,
  createInwardSchema,
  gateEntrySchema,
  inwardDiscrepancySchema,
  inwardLineSchema,
  inwardListSchema,
  inwardSchema,
  listInwardsQuerySchema,
  updateInwardDiscrepancySchema,
  updateInwardLineSchema,
} from './inward.schema.js';

const inwardParam = z.object({ orgId: z.string().uuid(), id: z.string().uuid() });
const lineParam = z.object({
  orgId: z.string().uuid(),
  id: z.string().uuid(),
  lineId: z.string().uuid(),
});
const discrepancyParam = z.object({
  orgId: z.string().uuid(),
  id: z.string().uuid(),
  discrepancyId: z.string().uuid(),
});

/** The errors every one of these routes can return, so each entry lists only its own. */
const commonErrors = {
  401: errorResponse('Not authenticated'),
  403: errorResponse('Not a member of the organization'),
  default: errorResponse('Unexpected error'),
};

/**
 * OpenAPI registration for receiving.
 *
 * One path, on the customer prefix only, matching the single mount — the docs describe what is
 * reachable, so registering a vendor path the route table has no entry for would document a 404.
 * Written out rather than looped over a portal list the way `inventory.docs.ts` does, because
 * there is one of each; the loop comes back with the second prefix, not before.
 */
export const registerInwardDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/inwards',
    tags: ['Inward'],
    summary: "List the org's receipts",
    description:
      'One page of receipts, newest first, scoped to the org in the path. Every filter is ' +
      'optional and they combine.\n\n' +
      '`q` matches the receipt number or the vendor name. `status`, `source` and `kind` are ' +
      'exact. The two date ranges answer different questions: `expectedFrom`/`expectedTo` ' +
      'read the expected delivery date ("what is due this week"), `createdFrom`/`createdTo` ' +
      'read when the receipt was booked. Each bound accepts a plain date (`2026-09-22`) or a ' +
      'full timestamp; a plain date means the whole day, so `expectedTo=2026-09-22` includes ' +
      'a delivery expected that afternoon. A range whose end precedes its start is rejected ' +
      'rather than answered with nothing.\n\n' +
      '`limit` is the page size, from 1 to 100, default 20. `pagination.total` counts the ' +
      'rows matching the filters, not the whole table, so "showing 20 of 143" is honest.\n\n' +
      'Each row carries `lineCount` and `expectedQtyTotal` computed in SQL rather than the ' +
      'lines themselves. `expectedQtyTotal` sums what was promised, which is all a receipt ' +
      'at `expected` knows.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid() }),
      query: listInwardsQuerySchema,
    },
    responses: {
      200: jsonResponse('One page of receipts', inwardListSchema),
      400: errorResponse(
        'Invalid query — an unknown parameter, a bad date, or an inverted range',
      ),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/inwards',
    tags: ['Inward'],
    summary: 'Record a delivery the org is expecting',
    description:
      'Creates a receipt by hand, for a delivery that has NOT arrived yet — it lands at ' +
      'status `expected`, and the gate person later verifies the physical arrival against ' +
      "it. The receipt number is not supplied: the server allocates it from the org's own " +
      'gap-free counter (INW-000001, INW-000002, …) and returns it.\n\n' +
      'The sender is a plain `vendorName`. `vendorOrgId` is NOT accepted: the vendor org is a ' +
      'foreign reference, so the server derives it from the order rather than letting the body ' +
      'name a supplier the order disagrees with — sending it is a 400.\n\n' +
      "`orderId` IS accepted and optional, and it must be one of the calling org's own " +
      'purchase orders; an order belonging to anyone else answers 404 rather than 403, so the ' +
      'endpoint does not confirm that a row it will not accept exists. When it is supplied the ' +
      "receipt's `vendorOrgId` is set from that order's seller and every line carries the same " +
      "order id. `projectId` remains the dispatch path's to set. The response carries all " +
      'three (null where this path does not fill them) so a client need not branch on how the ' +
      'row was created.\n\n' +
      'Three values are fixed by the server: `source` is always `manual`, `status` always ' +
      '`expected`, and `kind` always `purchase` — the other kind, `free_issue`, is the ' +
      "customer's own material and requires the project link this endpoint does not take.\n\n" +
      '`lines[]` is optional and records what is EXPECTED — the receipt and all its lines are ' +
      'written in one transaction, so a failure leaves nothing behind. Each line needs ' +
      '`expectedQty` and at least one of `mpn` or `description`; a bare PCB has no MPN and an ' +
      'unlabelled bag has only a description, so identity is deliberately loose. `lineNo` is ' +
      'assigned from array order. The same MPN may appear on two lines — one part legitimately ' +
      'arrives as two lots. `receivedQty` stays null until the gate counts the cartons.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid() }),
      body: jsonBody(createInwardSchema),
    },
    responses: {
      201: jsonResponse('Inward created', inwardSchema),
      400: errorResponse(
        'Validation error — a missing vendorName, or an unknown field such as vendorOrgId',
      ),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse(
        'Purchase order not found — no such order, or it belongs to another org (ORDER_NOT_FOUND)',
      ),
      409: errorResponse('Receipt number already in use'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/inwards/from-order/{orderId}',
    tags: ['Inward'],
    summary: 'Raise a receipt for what is still outstanding on a purchase order',
    description:
      'Creates an `expected` receipt with one line per order item, vendor and PO number taken ' +
      "from the order. The order must be one of the calling org's own; anyone else's answers 404.\n\n" +
      'Each line expects only what is still OUTSTANDING: ordered, less cancelled, less what the ' +
      "org's other live (not cancelled) receipts for this order already expect — a receipt the " +
      "vendor's dispatch raised, or an earlier call. Items with nothing outstanding are left " +
      'out, and the order is locked while this is worked out, so two calls at once cannot both ' +
      'expect the full quantity.\n\n' +
      'Refused with 409 when the order is not live (`ORDER_NOT_RECEIVABLE` — draft, cancelled or ' +
      'expired) or when every item is already expected (`ORDER_ALREADY_EXPECTED`). The body is ' +
      'optional.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), orderId: z.string().uuid() }),
      body: jsonBody(createInwardFromOrderSchema.unwrap()),
    },
    responses: {
      201: jsonResponse('Inward created', inwardSchema),
      400: errorResponse(
        'Validation error, or an order with no items (ORDER_HAS_NO_ITEMS)',
      ),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Purchase order not found (ORDER_NOT_FOUND)'),
      409: errorResponse(
        'The order is not live (ORDER_NOT_RECEIVABLE), or nothing on it is outstanding (ORDER_ALREADY_EXPECTED)',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/inwards/{id}',
    tags: ['Inward'],
    summary: 'One receipt with every line',
    description:
      'The full receipt, with `lines` in line order. A receipt belonging to another org answers ' +
      '404 rather than 403, so the endpoint does not confirm that a row it will not return exists.',
    security: [{ bearerAuth: [] }],
    request: { params: inwardParam },
    responses: {
      200: jsonResponse('The receipt', inwardSchema),
      400: errorResponse('Invalid id'),
      404: errorResponse('Inward not found'),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/inwards/{id}/lines',
    tags: ['Inward'],
    summary: 'Append a line to a receipt',
    description:
      'Adds one line and returns it. `lineNo` is assigned by the server from the end of the ' +
      'existing series, under a lock on the receipt, so two people adding at once get 4 and 5 ' +
      'rather than a conflict. Numbers are never reused.\n\n' +
      'Unlike the lines sent with a create, `expectedQty` is optional here and `receivedQty` is ' +
      'accepted, with at least one required: material found at the gate that appears on no ' +
      'paperwork has no expectation to record, only a count. Sent with an `expectedQty`, ' +
      '`receivedQty` may only be zero (the paperwork promised something and the carton was ' +
      'empty); any other count of an expected line comes from its GRN cartons.\n\n' +
      'Rejected with 409 once the receipt is `completed` (a GRN cites these lines) or ' +
      '`cancelled`.',
    security: [{ bearerAuth: [] }],
    request: { params: inwardParam, body: jsonBody(addInwardLineSchema) },
    responses: {
      201: jsonResponse('The line', inwardLineSchema),
      400: errorResponse('Validation error — no quantity, or a pcb line carrying an mpn'),
      404: errorResponse('Inward not found'),
      409: errorResponse('The receipt is completed or cancelled'),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/customer/orgs/{orgId}/inwards/{id}/lines/{lineId}',
    tags: ['Inward'],
    summary: 'Edit one line',
    description:
      'Every field is optional and at least one is required. Sending `null` CLEARS a field; ' +
      'omitting the key leaves it alone.\n\n' +
      'The identity rules are checked against the line as it will be AFTER the write, not ' +
      'against the body: whether a cleared description is legal depends on the `materialKind` ' +
      'already stored, so clearing it on a board is refused even when the kind is not resent. ' +
      '`lineNo` is not editable — it is the number written on the sheet somebody annotated. ' +
      "`receivedQty` is not editable either: it is the sum of the line's GRN cartons.\n\n" +
      'Rejected with 409 once the receipt is `completed` or `cancelled`.',
    security: [{ bearerAuth: [] }],
    request: { params: lineParam, body: jsonBody(updateInwardLineSchema) },
    responses: {
      200: jsonResponse('The updated line', inwardLineSchema),
      400: errorResponse(
        'Validation error — an empty body, or a line left with no identity',
      ),
      404: errorResponse('Inward or line not found'),
      409: errorResponse('The receipt is completed or cancelled'),
      ...commonErrors,
    },
  });
  registry.registerPath({
    method: 'patch',
    path: '/customer/orgs/{orgId}/inwards/{id}/gate-entry',
    tags: ['Inward'],
    summary: 'Record the arrival',
    description:
      'Stores the arrival details and the gate paperwork, and moves the receipt from `expected` ' +
      'to `in_progress`. `arrivedAt` defaults to server time, because a client clock can be out ' +
      'and this timestamp is evidence. If `documentMatched` is false, an open discrepancy note ' +
      'is automatically recorded with category `doc_mismatch`.\n\n' +
      'NOTHING IS UPLOADED HERE. The gate scans the barcode on the invoice, the challan and the ' +
      'PO and ticks what it checked; the papers leave with the driver. Only the purchase order ' +
      'is filed, and it carries no file — our PO is already on the platform, so ' +
      '`purchaseOrderVerified` alone records that the gate compared the delivery against it. ' +
      'Vehicle number is optional — a hand-carried or courier delivery has none.\n\n' +
      'The documents are the FULL set, not a patch: a kind left out of the body has its row ' +
      'removed, so re-send what should stay attached. An existing verification keeps its ' +
      'original actor and timestamp rather than being re-stamped.\n\n' +
      'Permitted from `expected` or `in_progress` — re-sending corrected values is the same ' +
      'operation. Any other state answers 409. `receivedCartonCount` may be zero.',
    security: [{ bearerAuth: [] }],
    request: { params: inwardParam, body: jsonBody(gateEntrySchema) },
    responses: {
      200: jsonResponse('The receipt', inwardSchema),
      400: errorResponse('Validation error'),
      404: errorResponse('Inward not found'),
      409: errorResponse('The receipt is not in a state this applies to'),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/inwards/{id}/discrepancies',
    tags: ['Inward'],
    summary: 'Record a discrepancy against a receipt or line',
    description:
      'Records a discrepancy note (damage, shortage, excess, mpn mismatch, mislabeled, doc mismatch) ' +
      'against the receipt or a specific line. Open discrepancies block subsequent GRN issuance.',
    security: [{ bearerAuth: [] }],
    request: { params: inwardParam, body: jsonBody(createInwardDiscrepancySchema) },
    responses: {
      201: jsonResponse('The created discrepancy note', inwardDiscrepancySchema),
      400: errorResponse('Validation error'),
      404: errorResponse('Inward or line not found'),
      409: errorResponse('Inward is completed or cancelled'),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/inwards/{id}/discrepancies',
    tags: ['Inward'],
    summary: 'List discrepancies for a receipt',
    description:
      'Returns all discrepancy notes recorded for the specified inward receipt, sorted newest first.',
    security: [{ bearerAuth: [] }],
    request: { params: inwardParam },
    responses: {
      200: jsonResponse('List of discrepancies', z.array(inwardDiscrepancySchema)),
      404: errorResponse('Inward not found'),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/customer/orgs/{orgId}/inwards/{id}/discrepancies/{discrepancyId}',
    tags: ['Inward'],
    summary: 'Update or resolve a discrepancy',
    description:
      'Updates the status (resolved or cancelled) and remarks for a discrepancy note. Resolving ' +
      'a note issues any draft GRN it was the last thing holding, which sends those cartons to ' +
      'IQC.',
    security: [{ bearerAuth: [] }],
    request: { params: discrepancyParam, body: jsonBody(updateInwardDiscrepancySchema) },
    responses: {
      200: jsonResponse('The updated discrepancy note', inwardDiscrepancySchema),
      400: errorResponse('Validation error'),
      404: errorResponse('Inward or discrepancy not found'),
      ...commonErrors,
    },
  });
};
