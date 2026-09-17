import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { routeMapFor } from '../features/permissions/permissions.constants.js';
import { permissionSeed } from '../features/permissions/seed/permission-seed.js';
import { ORG_FACES, STANDARD_ACCESS_GROUP_KEY } from '../shared/constants/constants.js';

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
 *     promise the backfill makes to existing members: same access as before, no more.
 *
 * It reads the route SOURCE rather than walking the Express stack, because a router doesn't
 * expose its middleware's arguments — the key is only visible in the call site.
 */

const featuresDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../features',
);

// Routers with no org in context (account-level, public, webhooks) or on the platform tree,
// where `checkPermission` must never appear. Matched against the path relative to features/.
const UNGATED_ROUTERS = [
  /^auth\//,
  /^me\//,
  /^mfa\//,
  /^fx\//,
  /^mpn\//,
  /\.platform\.routes\.ts$/,
  /^org-invites\/org-invites\.neutral\.routes\.ts$/,
  /^payments\/payment\.webhook\.routes\.ts$/,
  // The permission APIs gate themselves: any member for the catalogue, requireOwner per route
  // for access editing — a permission key there would let access be granted to grant access.
  /^permissions\//,
];

// Individual account-level routes that share a file with org-scoped ones.
const UNGATED_ROUTES = new Set(['organizations/organizations.routes.ts POST /']);

const ROUTE_CALL = /\w+\.(get|post|put|patch|delete)\(\s*'([^']*)'/g;
const PERMISSION_CALL =
  /checkPermission\(\s*'([^']+)'\s*(,\s*\{\s*legacyOwnerOnly:\s*true\s*\})?/g;

const listRouteFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listRouteFiles(full);
    return entry.name.endsWith('.routes.ts') ? [full] : [];
  });

/** The source of one call, from its name to the matching close paren. */
const callBody = (source: string, start: number): string => {
  let depth = 0;
  for (let i = source.indexOf('(', start); i < source.length; i++) {
    if (source[i] === '(') depth++;
    else if (source[i] === ')' && --depth === 0) return source.slice(start, i + 1);
  }
  return source.slice(start);
};

const errors: string[] = [];
const usedKeys = new Set<string>();
// A key is owner-only when every route naming it was owner-only before permissions existed.
const openKeys = new Set<string>();

for (const file of listRouteFiles(featuresDir)) {
  const relative = path.relative(featuresDir, file).split(path.sep).join('/');
  if (UNGATED_ROUTERS.some((pattern) => pattern.test(relative))) continue;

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
    const [, key, legacyOwnerOnly] = gates[0];
    usedKeys.add(key);
    if (!legacyOwnerOnly) openKeys.add(key);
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
