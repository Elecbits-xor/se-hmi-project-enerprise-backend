import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { CONTAINER_STATUSES } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import {
  containerListSchema,
  containerSchema,
  createContainerSchema,
  updateContainerSchema,
} from './containers.schema.js';

/**
 * OpenAPI registration for containers.
 *
 * Every path is registered TWICE, once per portal prefix, because the same router mounts on both
 * trees — a carrier is org-scoped, not portal-scoped.
 */
const PORTALS = ['customer', 'vendor'] as const;

const orgParam = z.object({ orgId: z.string().uuid() });
const containerParam = z.object({ orgId: z.string().uuid(), id: z.string().uuid() });

/** The errors every one of these routes can return, so each entry lists only its own. */
const commonErrors = {
  401: errorResponse('Not authenticated'),
  403: errorResponse('Not a member of the organization'),
  default: errorResponse('Unexpected error'),
};

/** What a container IS, said once and appended where a client needs it to read the fields. */
const WHAT_IT_IS =
  'A container is a movable carrier — a tray, reel, tube, magazine, tote, box or pallet. It is ' +
  'NOT a sixth level of the storage grid: a zone, aisle, rack, shelf or bin cannot move, while a ' +
  'carrier is in one bin today and on the line tomorrow, keeping the code printed on it ' +
  'throughout. So its location is one nullable `currentBinId` that is updated, not a parent. ';

/** How a client is meant to fill in `containerTypeId`, since nothing here enumerates the choices. */
const TYPE_ID =
  '`containerTypeId` names a row in the platform-wide `packagings` list — which kinds of carrier ' +
  "exist is that list's business, not this endpoint's. Fetch the list, let the user pick, and send " +
  'the id; an id that names nothing is a 404 and one the platform has retired is a 409. Only some ' +
  'of that list are things a carrier can BE — a reel is a physical object, while a form like cut ' +
  'tape describes how parts were supplied — so narrow the picker to the carrier forms your site ' +
  'uses. The response sends the form back joined as `containerType` (id, code, name and the word ' +
  'it prints as), so rendering a list of carriers needs no second request. ';

export const registerContainersDocs = (registry: OpenAPIRegistry): void => {
  for (const portal of PORTALS) {
    const base = `/${portal}/orgs/{orgId}/containers`;
    const tags = ['Containers'];

    registry.registerPath({
      method: 'post',
      path: base,
      tags,
      summary: 'Register a container',
      description:
        WHAT_IT_IS +
        TYPE_ID +
        'Only the type is required, because a carrier is registered the moment it is labelled — ' +
        'usually before anyone has measured what it holds or decided where it lives. The ' +
        "container code is NOT supplied: the server allocates it from the org's own counter " +
        '(CNT-001, CNT-002, …), returns it, and it cannot be edited afterwards, since it is the ' +
        'value printed on the carrier and scanned off it. `name` is optional and normally left ' +
        'out — nobody names the four hundredth identical tray. `currentBinId` is optional ' +
        'because null is a real state and not a gap (in transit, out on the line, arrived and ' +
        'not yet put away); when given it must be an ACTIVE bin in this org. A capacity is a ' +
        'quantity AND a unit or neither (400), positive, and at most three decimals; a capacity ' +
        'left out means UNKNOWN and never unlimited. `isEsdProtected` describes the carrier ' +
        'itself — a conductive tray or shielded bag — and is separate from the zone the bin ' +
        'sits in, because a part is only protected when both are. ' +
        'THE CONTAINER IS CREATED EMPTY and there is no field to say otherwise: what is inside ' +
        'is a property of the stock, so a body carrying `contents`, `items`, `quantity` or a ' +
        'material is rejected (400) rather than silently ignored.',
      security: [{ bearerAuth: [] }],
      request: { params: orgParam, body: jsonBody(createContainerSchema) },
      responses: {
        201: jsonResponse('Container created', containerSchema),
        400: errorResponse(
          'Validation error — an unknown field, a half-stated capacity, or a value out of range',
        ),
        404: errorResponse(
          'The container type, the bin or the unit of measure does not exist for this caller',
        ),
        409: errorResponse(
          'The container type, bin or unit of measure has been disabled',
        ),
        ...commonErrors,
      },
    });

    registry.registerPath({
      method: 'get',
      path: base,
      tags,
      summary: "List the org's containers",
      description:
        'Each row carries `containerType` joined from the packaging list, `currentBin` joined whole ' +
        '(id, code, name and the warehouse it stands in) and `capacityUom` joined as id, code and ' +
        'symbol, so a table of carriers renders what each one is, where it is and what its capacity ' +
        'means without a request per row; the three id fields are still there, and are what a PATCH ' +
        'sends. `search` matches ' +
        'the container code or the name, since a storekeeper types whichever is in front of them. ' +
        '`warehouseId` asks which carriers are in a building and is resolved THROUGH the bin — a ' +
        'container has no warehouse of its own precisely because it moves — so it also excludes ' +
        'carriers with no location. `unassigned=true` asks for exactly those: the carriers in ' +
        'transit or not yet put away, which is the list a putaway worklist is built from. ' +
        '`containerTypeId`, `currentBinId` and `status` narrow the usual way. All filters ' +
        'combine. Ordered by creation time.',
      security: [{ bearerAuth: [] }],
      request: {
        params: orgParam,
        query: z.object({
          search: z.string().optional(),
          status: z.enum(CONTAINER_STATUSES).optional(),
          containerTypeId: z.string().uuid().optional(),
          currentBinId: z.string().uuid().optional(),
          warehouseId: z.string().uuid().optional(),
          unassigned: z.enum(['true', 'false']).optional(),
          sort: z.enum(['asc', 'desc']).optional(),
          limit: z.number().int().optional(),
          offset: z.number().int().optional(),
        }),
      },
      responses: {
        200: jsonResponse('A page of containers', containerListSchema),
        400: errorResponse('Invalid query parameters'),
        ...commonErrors,
      },
    });

    registry.registerPath({
      method: 'get',
      path: `${base}/{id}`,
      tags,
      summary: 'Get one container',
      security: [{ bearerAuth: [] }],
      request: { params: containerParam },
      responses: {
        200: jsonResponse('Container', containerSchema),
        400: errorResponse('Invalid id'),
        404: errorResponse('Container not found'),
        ...commonErrors,
      },
    });

    registry.registerPath({
      method: 'patch',
      path: `${base}/{id}`,
      tags,
      summary: 'Edit a container, including relocating and retiring it',
      description:
        'The container code is not editable — it is server-allocated and is the label the ' +
        'carrier physically bears. Sending `null` clears an optional field: a name nobody uses, ' +
        'a capacity nobody trusts, or `currentBinId` for a carrier that has left the building. ' +
        'Correcting a capacity means sending the half that is wrong; a body that would leave the ' +
        'pair half-set is a 409 (`CONTAINER_CAPACITY_INCOMPLETE`), because the request only ' +
        'sends one end and the database is the only place that sees both. ' +
        '`containerTypeId` is editable TODAY as a plain correction, and will stop being once ' +
        'stock names a carrier — changing what kind of thing it is rewrites the meaning of every ' +
        'quantity recorded inside it. `currentBinId` works the same way: relocating an EMPTY ' +
        'carrier is this edit, while moving an occupied one moves its contents too and will have ' +
        'to be posted as a stock movement instead of patched here. ' +
        '`status: "disabled"` is retirement and the only way a carrier leaves service — there is ' +
        'no DELETE, because receiving history names the tray material arrived in forever. Put ' +
        'the reason in `note`.',
      security: [{ bearerAuth: [] }],
      request: { params: containerParam, body: jsonBody(updateContainerSchema) },
      responses: {
        200: jsonResponse('The updated container', containerSchema),
        400: errorResponse(
          'Validation error, invalid id, an empty body, or an attempt to edit the code',
        ),
        404: errorResponse(
          'Container not found, or the container type, bin or unit of measure does not exist',
        ),
        409: errorResponse(
          'The container type, bin or unit of measure has been disabled, or the capacity would be ' +
            'left half-stated',
        ),
        ...commonErrors,
      },
    });
  }
};
