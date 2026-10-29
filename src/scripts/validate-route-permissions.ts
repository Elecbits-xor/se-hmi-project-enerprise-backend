import { readFileSync } from 'node:fs';
import { routeMapFor } from '../features/permissions/permissions.constants.js';
import { permissionSeed } from '../features/permissions/seed/permission-seed.js';
import { ORG_FACES, STANDARD_ACCESS_GROUP_KEY } from '../shared/constants/constants.js';
import { PERMISSIONS } from '../shared/constants/permissions.js';
import {
  PERMISSION_CALL,
  UNGATED_ROUTES,
  callBody,
  featureRelative,
  isUngatedRouter,
  listRouteFiles,
} from './lib/route-scan.js';

/**
 * CLI: check the route files against the permission catalogue.
 *   npm run validate:permissions
 *
 * The catalogue's own coherence (cycles, dangling ids) is checked when it is imported; this
 * checks the other half — that the routers actually use it the way the catalogue claims:
 *
 *  1. Every org-scoped route carries exactly ONE gate: a single `checkPermission(key)`, or a
 *     router-level `requireOwner` (member, invitation, role and access management, which stay
 *     owner-only by design). Zero means an ungated route; two means a key nobody can reason about.
 *  2. Every key a route names exists in the catalogue, and every catalogue key that claims to
 *     gate a route is named by one — a typo in either direction is a permission that silently
 *     grants or guards nothing.
 *  3. `standard-access` holds exactly the keys of routes that were NOT owner-only, which is the
 *     promise the backfill makes to existing members: same access as before, no more. The
 *     exception is `RESTRICTED_KEYS`, open routes whose key is still granted only by choice.
 *
 * The route-file scanning (which routers are ungated, how a gate is recognised) is shared with
 * `sync:permissions` through `lib/route-scan.ts`, so the two can't disagree about a route.
 */

const keyOf = (resource: string, action: string): string | undefined =>
  (PERMISSIONS as Record<string, Record<string, string> | undefined>)[resource]?.[action];

// Keys that were never owner-only but are still granted deliberately, so `standard-access` must
// not carry them: an adjustment changes stock with no vendor, invoice or inspection behind it,
// and a reservation takes stock away from every other project (see the stock route files).
const RESTRICTED_KEYS = new Set<string>([
  PERMISSIONS.STOCK.ADJUST,
  PERMISSIONS.STOCK.RESERVE,
]);

const errors: string[] = [];
const usedKeys = new Set<string>();
// A key is owner-only when every route naming it was owner-only before permissions existed.
const openKeys = new Set<string>();

// Only the method and path are needed here; the shared ROUTE_CALL also captures the router.
const ROUTE_CALL = /\w+\.(get|post|put|patch|delete)\(\s*'([^']*)'/g;

for (const file of listRouteFiles()) {
  const relative = featureRelative(file);
  if (isUngatedRouter(relative)) continue;

  const source = readFileSync(file, 'utf8');
  const ownerRouter = /\.use\([^)]*\brequireOwner\b/.test(source);

  for (const match of source.matchAll(ROUTE_CALL)) {
    const label = `${relative} ${match[1].toUpperCase()} ${match[2]}`;
    if (UNGATED_ROUTES.has(label)) continue;

    const gates = [...callBody(source, match.index).matchAll(PERMISSION_CALL)];
    if (ownerRouter) {
      if (gates.length > 0) errors.push(`${label}: owner-only router also names a key`);
      continue;
    }
    if (gates.length !== 1) {
      errors.push(
        `${label}: expected exactly one checkPermission, found ${gates.length}`,
      );
      continue;
    }
    const [, resource, action, legacyOwnerOnly] = gates[0];
    const key = keyOf(resource, action);
    if (!key) {
      errors.push(`${label}: PERMISSIONS.${resource}.${action} is not a defined key`);
      continue;
    }
    usedKeys.add(key);
    if (!legacyOwnerOnly && !RESTRICTED_KEYS.has(key)) openKeys.add(key);
  }
}

// Neutral routes (no org in the path) can carry no gate, and were open to every signed-in user
// before permissions existed, so their keys count as open.
for (const face of ORG_FACES) {
  for (const [key, routes] of routeMapFor(face)) {
    if (routes.every((route) => !route.includes('/orgs/:orgId'))) openKeys.add(key);
  }
}

for (const face of ORG_FACES) {
  const catalogueKeys = new Set(
    permissionSeed.permissions.filter((p) => p.portalType === face).map((p) => p.key),
  );
  const keyById = new Map(permissionSeed.permissions.map((p) => [p.id, p.key]));

  for (const key of routeMapFor(face).keys()) {
    if (!catalogueKeys.has(key))
      errors.push(`${face}: route map names unknown key ${key}`);
  }

  const standardAccess = permissionSeed.permissionGroups.find(
    (g) => g.key === STANDARD_ACCESS_GROUP_KEY && g.portalType === face,
  );
  if (!standardAccess) {
    errors.push(`${face}: no ${STANDARD_ACCESS_GROUP_KEY} group`);
    continue;
  }
  const standardKeys = new Set(
    permissionSeed.permissionGroupPermissions
      .filter((link) => link.groupId === standardAccess.id)
      .map((link) => keyById.get(link.permissionId) ?? link.permissionId),
  );
  for (const key of catalogueKeys) {
    const expected = openKeys.has(key);
    if (expected && !standardKeys.has(key)) {
      errors.push(`${face}: ${STANDARD_ACCESS_GROUP_KEY} is missing open key ${key}`);
    }
    if (!expected && standardKeys.has(key)) {
      errors.push(`${face}: ${STANDARD_ACCESS_GROUP_KEY} grants owner-only key ${key}`);
    }
  }
}

const allCatalogueKeys = new Set(permissionSeed.permissions.map((p) => p.key));
for (const key of usedKeys) {
  if (!allCatalogueKeys.has(key)) errors.push(`route names unknown key ${key}`);
}

// PERMISSIONS is hand-kept beside the seed JSON, so check both directions: a constant with no
// catalogue row gates on a key nobody can be granted, and a row with no constant can't be used.
const constantKeys = new Set<string>(
  Object.values(PERMISSIONS).flatMap((actions) => Object.values(actions)),
);
for (const key of constantKeys) {
  if (!allCatalogueKeys.has(key)) errors.push(`PERMISSIONS names unknown key ${key}`);
}
for (const key of allCatalogueKeys) {
  if (!constantKeys.has(key)) errors.push(`PERMISSIONS is missing catalogue key ${key}`);
}
for (const face of ORG_FACES) {
  for (const key of routeMapFor(face).keys()) {
    // Owner-managed keys are catalogued for the tree but gated by requireOwner, not by name.
    if (
      !usedKeys.has(key) &&
      !openKeys.has(key) &&
      !/^(member|member-invitation):/.test(key)
    ) {
      errors.push(`${face}: ${key} gates routes in the map but no route names it`);
    }
  }
}

if (errors.length > 0) {
  console.error(`Route permission validation failed (${errors.length}):`);
  for (const error of errors) console.error(`  - ${error}`);
  process.exit(1);
}
console.log(
  `Route permissions valid: ${usedKeys.size} keys across the org-scoped routers.`,
);
