import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import type { ZodType } from 'zod';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { STORAGE_LOCATION_STATUSES } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import {
  aisleListSchema,
  aisleSchema,
  binListSchema,
  binSchema,
  createAisleSchema,
  createBinSchema,
  createRackSchema,
  createShelfSchema,
  createZoneSchema,
  rackListSchema,
  rackSchema,
  shelfListSchema,
  shelfSchema,
  updateAisleSchema,
  updateBinSchema,
  updateRackSchema,
  updateShelfSchema,
  updateZoneSchema,
  zoneListSchema,
  zoneSchema,
} from './storage.schema.js';

/**
 * OpenAPI registration for the storage grid.
 *
 * Registered from a table rather than twenty hand-written entries, which is the exception to
 * how the other features here are documented and is earned by the shape of this one: the five
 * levels answer the same four requests with the same parameters, statuses and errors, and only
 * the prose and the schemas differ. Written out longhand, the parts that must stay identical
 * would be the parts most likely to drift — one level's list quietly missing its 400, another
 * one's PATCH not mentioning that re-parenting clears the ancestors it omitted.
 *
 * Every path is registered twice, once per portal prefix, because the same router mounts on
 * both trees — storage is org-scoped, not portal-scoped.
 */
const PORTALS = ['customer', 'vendor'] as const;

const orgParam = z.object({ orgId: z.string().uuid() });
const locationParam = z.object({ orgId: z.string().uuid(), id: z.string().uuid() });

/** The errors every one of these routes can return, so each entry lists only its own. */
const commonErrors = {
  401: errorResponse('Not authenticated'),
  403: errorResponse('Not a member of the organization'),
  default: errorResponse('Unexpected error'),
};

/** The filters, pagination and ordering shared by all five list endpoints. */
const listQueryBase = {
  search: z.string().optional(),
  status: z.enum(STORAGE_LOCATION_STATUSES).optional(),
  warehouseId: z.string().uuid().optional(),
  sort: z.enum(['asc', 'desc']).optional(),
  limit: z.number().int().optional(),
  offset: z.number().int().optional(),
};

/** How the five levels differ: their prose, their schemas and which ancestors they accept. */
type Level = {
  /** Path segment and the key the list response is under. */
  segment: string;
  /** How the level is named in generated summaries and error text. */
  noun: string;
  /** The ancestor query filters this level offers, widest last. */
  ancestorFilters: readonly string[];
  /** Ancestors a body may name, for the 404/409 text. Empty for zones. */
  ancestors: readonly string[];
  createSchema: ZodType;
  updateSchema: ZodType;
  itemSchema: ZodType;
  listSchema: ZodType;
  createSummary: string;
  createDescription: string;
  listDescription: string;
  updateDescription: string;
};

/** What every level's PATCH has to say about ancestors, since the rule is not obvious and is
 *  the one a client gets wrong. Appended to the levels that have more than one ancestor. */
const REPARENTING =
  ' Re-parenting: sending ANY ancestor field replaces the whole parent reference, so the ' +
  'ancestor fields left out of that body are CLEARED. Moving a location is therefore one ' +
  'request — the intermediate state a two-request move would pass through is exactly what the ' +
  'at-most-one-parent rule rejects (409). Send `null` to detach it up to the building itself.';

/** What a retirement means, identically at all five levels. */
const RETIREMENT =
  ' `status: "disabled"` is retirement and does not cascade downward: material is still ' +
  'physically inside, and stock movements name these locations forever. What it stops is ' +
  'anything NEW being attached or stored here.';

const LEVELS: readonly Level[] = [
  {
    segment: 'zones',
    noun: 'zone',
    ancestorFilters: [],
    ancestors: [],
    createSchema: createZoneSchema,
    updateSchema: updateZoneSchema,
    itemSchema: zoneSchema,
    listSchema: zoneListSchema,
    createSummary: 'Create a zone',
    createDescription:
      'A zone is a functional area of a building — receiving, raw store, WIP, quarantine, ' +
      'finished goods. It hangs straight off its warehouse, so it takes no ancestor id. This ' +
      'is the level that carries the ENVIRONMENT, because that is how an electronics store is ' +
      'actually partitioned: `isEsdProtected` and the temperature/humidity limits are what ' +
      'put-away checks before writing a moisture-sensitive part into a location. Both ends of ' +
      'the temperature band are optional and may be sent alone — "keep above 15°C" is a real ' +
      'instruction — but a pair that reads backwards is rejected. The zone code is NOT ' +
      "supplied: the server allocates it from the org's own counter (ZN-001, ZN-002, …), " +
      'returns it, and it cannot be edited afterwards.',
    listDescription:
      '`warehouseId` narrows to one building, which is what a warehouse page lists. `search` ' +
      'matches the zone code or the name, since a storekeeper types whichever is in front of ' +
      'them, and `status` narrows to locations in or out of service. All filters combine. ' +
      'Ordered by creation time.',
    updateDescription:
      'The zone code and `warehouseId` are not editable — the code is the label on a door and ' +
      'a zone cannot be carried to another building. Sending `null` for a temperature or ' +
      'humidity limit clears it: the area has been taken off environmental control. Raising ' +
      'a minimum past a maximum already stored in the row is a 409 ' +
      '(`ZONE_TEMPERATURE_BAND_INVALID`) — the request only sends one end, so the database is ' +
      'the only place that sees both.',
  },
  {
    segment: 'aisles',
    noun: 'aisle',
    ancestorFilters: ['zoneId'],
    ancestors: ['zone'],
    createSchema: createAisleSchema,
    updateSchema: updateAisleSchema,
    itemSchema: aisleSchema,
    listSchema: aisleListSchema,
    createSummary: 'Create an aisle',
    createDescription:
      'An aisle is a walkway between runs of racking — the level that exists for NAVIGATION. ' +
      'Nothing is ever booked to an aisle; what it contributes is `traversalSequence`, the ' +
      'order a picker walks them, which is what turns a pick list into a route. Number it ' +
      'sparsely (10, 20, 30…) so an aisle can later be inserted between two existing ones ' +
      'without renumbering the floor. `zoneId` is optional — omit it in a building that is not ' +
      'divided into zones — and when given must be an active zone in the SAME warehouse. The ' +
      'aisle code is server-allocated (AI-001, AI-002, …).',
    listDescription:
      'Ordered by `traversalSequence` — walk order, the reason the column exists — with aisles ' +
      'that have none placed last. `zoneId` narrows to one zone, `warehouseId` to one ' +
      'building, `search` matches the aisle code or the name, `status` narrows to aisles in or ' +
      'out of service. All filters combine.',
    updateDescription:
      'The aisle code and `warehouseId` are not editable. `zoneId` re-parents: a value moves ' +
      'the aisle into that zone (active, same building), and `null` detaches it to hang ' +
      'directly off the warehouse.',
  },
  {
    segment: 'racks',
    noun: 'rack',
    ancestorFilters: ['aisleId', 'zoneId'],
    ancestors: ['aisle', 'zone'],
    createSchema: createRackSchema,
    updateSchema: updateRackSchema,
    itemSchema: rackSchema,
    listSchema: rackListSchema,
    createSummary: 'Create a rack',
    createDescription:
      'A rack is a bay of racking, a cabinet or a cupboard, and it carries `maxLoadKg` — the ' +
      'load rating belongs here because it is a property of the steel rather than of a shelf ' +
      'plate or the bin sitting on it. It may hang off an aisle, off a zone (a lone cabinet in ' +
      'a quarantine area) or off the building itself, but AT MOST ONE of `aisleId`/`zoneId` may ' +
      'be sent: two ancestors would give "where is this" two answers that disagree. Whichever ' +
      'is given must be active and in the same warehouse. The rack code is server-allocated ' +
      '(RK-001, RK-002, …).',
    listDescription:
      '`aisleId` and `zoneId` narrow to one ancestor, `warehouseId` to one building. `search` ' +
      'matches the rack code or the name and `status` narrows to racks in or out of service. A ' +
      'row with both ancestor ids null hangs directly off the warehouse. All filters combine.',
    updateDescription:
      'The rack code and `warehouseId` are not editable, and `maxLoadKg` accepts `null` to ' +
      'clear a rating that was recorded wrongly.',
  },
  {
    segment: 'shelves',
    noun: 'shelf',
    ancestorFilters: ['rackId', 'aisleId', 'zoneId'],
    ancestors: ['rack', 'aisle', 'zone'],
    createSchema: createShelfSchema,
    updateSchema: updateShelfSchema,
    itemSchema: shelfSchema,
    listSchema: shelfListSchema,
    createSummary: 'Create a shelf',
    createDescription:
      'A shelf is one level of a rack. It is its own row because a picker is told a level, a ' +
      'label is printed per level, and the two things that vary between levels decide what may ' +
      'go there: `heightFromFloorMm` (can it be reached without a ladder) and `maxLoadKg` ' +
      '(will the plate take a heavy reel). `levelNumber` counts up from 1 at the bottom and is ' +
      'kept separate from the code because "the third level" has to be answerable without ' +
      'parsing a label. At most one of `rackId`/`aisleId`/`zoneId`, active and in the same ' +
      'warehouse. The shelf code is server-allocated (SH-001, SH-002, …).',
    listDescription:
      'Ordered by `levelNumber` — bottom-up is how a rack is walked and labelled — with ' +
      'shelves that have none placed last. `rackId`, `aisleId` and `zoneId` narrow to one ' +
      'ancestor, `warehouseId` to one building; `search` matches the shelf code or the name ' +
      'and `status` narrows to shelves in or out of service. All filters combine.',
    updateDescription:
      'The shelf code and `warehouseId` are not editable. `levelNumber`, ' +
      '`heightFromFloorMm` and `maxLoadKg` accept `null` to clear a value.',
  },
  {
    segment: 'bins',
    noun: 'bin',
    ancestorFilters: ['shelfId', 'rackId', 'aisleId', 'zoneId'],
    ancestors: ['shelf', 'rack', 'aisle', 'zone'],
    createSchema: createBinSchema,
    updateSchema: updateBinSchema,
    itemSchema: binSchema,
    listSchema: binListSchema,
    createSummary: 'Create a bin',
    createDescription:
      'A bin is the ATOMIC location — the narrowest thing a quantity can be booked to, and the ' +
      'code a scanner reads. Every level above it is structure; this is where material ' +
      'physically is. The internal clear dimensions are optional, because a "bin" is often a ' +
      'marked floor square or a drawer slot nobody has measured; where they are known they ' +
      'answer "will this reel fit" before a picker walks there. `allowsMixedItems` defaults to ' +
      'false: a single-part bin is what makes a blind cycle count meaningful, so mixing is a ' +
      'decision taken for bulk consumables rather than the assumption. At most one of ' +
      '`shelfId`/`rackId`/`aisleId`/`zoneId`, active and in the same warehouse — a floor-' +
      'stacked bulk area is legitimately warehouse → zone → bin, with the middle levels ' +
      'skipped. The bin code is server-allocated (BIN-001, BIN-002, …).',
    listDescription:
      '`shelfId`, `rackId`, `aisleId` and `zoneId` narrow to one ancestor, `warehouseId` to ' +
      'one building. `search` matches the bin code or the name — the scanner-readable code is ' +
      'the usual way in — and `status` narrows to bins in or out of service. All filters ' +
      'combine. Ordered by creation time.',
    updateDescription:
      'The bin code and `warehouseId` are not editable: the code is printed on the bin and the ' +
      'bin is in the building it is in. The dimensions accept `null` to clear a measurement.',
  },
];

/** "an active aisle, rack or zone in this org" — the entities a body's ids may fail to match. */
const ancestorList = (ancestors: readonly string[]): string => {
  if (ancestors.length === 1) return ancestors[0] as string;
  return `${ancestors.slice(0, -1).join(', ')} or ${ancestors[ancestors.length - 1]}`;
};

export const registerStorageDocs = (registry: OpenAPIRegistry): void => {
  for (const portal of PORTALS) {
    const base = `/${portal}/orgs/{orgId}/storage`;
    const tags = ['Storage locations'];

    for (const level of LEVELS) {
      const { segment, noun } = level;
      const Noun = noun[0]?.toUpperCase() + noun.slice(1);
      const hasAncestors = level.ancestors.length > 0;
      const reparents = level.ancestors.length > 1;

      // Every create and every edit can be told the building or a named ancestor is not this
      // org's (404) or is out of service (409), so those answers are described once here.
      const parentNotFound = hasAncestors
        ? `The warehouse, or the named ${ancestorList(level.ancestors)}, is not in this org`
        : 'The warehouse is not in this org';
      const parentConflict = hasAncestors
        ? 'The warehouse or the named parent is disabled, the parent is in a different ' +
          'warehouse, or more than one parent was named'
        : 'That warehouse is disabled';

      registry.registerPath({
        method: 'post',
        path: `${base}/${segment}`,
        tags,
        summary: level.createSummary,
        description:
          level.createDescription +
          ' `warehouseId` is required and must be an active warehouse in the ' +
          "caller's org — one that is not is a 404, and one that has been retired is a 409, " +
          'since adding storage to a building being wound down is work in the wrong place.',
        security: [{ bearerAuth: [] }],
        request: { params: orgParam, body: jsonBody(level.createSchema) },
        responses: {
          201: jsonResponse(`${Noun} created`, level.itemSchema),
          400: errorResponse(
            'Validation error — an unknown field, or a value out of range',
          ),
          404: errorResponse(parentNotFound),
          409: errorResponse(parentConflict),
          ...commonErrors,
        },
      });

      registry.registerPath({
        method: 'get',
        path: `${base}/${segment}`,
        tags,
        summary: `List ${segment}`,
        description: level.listDescription,
        security: [{ bearerAuth: [] }],
        request: {
          params: orgParam,
          query: z.object({
            ...listQueryBase,
            ...Object.fromEntries(
              level.ancestorFilters.map((filter) => [
                filter,
                z.string().uuid().optional(),
              ]),
            ),
          }),
        },
        responses: {
          200: jsonResponse(`A page of ${segment}`, level.listSchema),
          400: errorResponse('Invalid query parameters'),
          ...commonErrors,
        },
      });

      registry.registerPath({
        method: 'get',
        path: `${base}/${segment}/{id}`,
        tags,
        summary: `Get one ${noun}`,
        security: [{ bearerAuth: [] }],
        request: { params: locationParam },
        responses: {
          200: jsonResponse(Noun, level.itemSchema),
          400: errorResponse('Invalid id'),
          404: errorResponse(`${Noun} not found`),
          ...commonErrors,
        },
      });

      registry.registerPath({
        method: 'patch',
        path: `${base}/${segment}/{id}`,
        tags,
        summary: `Edit a ${noun}, including retiring it`,
        description:
          level.updateDescription + (reparents ? REPARENTING : '') + RETIREMENT,
        security: [{ bearerAuth: [] }],
        request: { params: locationParam, body: jsonBody(level.updateSchema) },
        responses: {
          200: jsonResponse(`The updated ${noun}`, level.itemSchema),
          400: errorResponse(
            'Validation error, invalid id, an empty body, or an attempt to edit the code',
          ),
          404: errorResponse(`${Noun} not found, or ${parentNotFound.toLowerCase()}`),
          409: errorResponse(parentConflict),
          ...commonErrors,
        },
      });
    }
  }
};
