import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Static scan of the Express route SOURCE, shared by the permission CLIs:
 *   - `validate:permissions` checks every org-scoped route carries exactly one gate;
 *   - `sync:permissions` adds the gates, catalogue rows and constants that are missing.
 *
 * It reads source rather than walking the Express stack, because a router doesn't expose its
 * middleware's arguments — the permission key is only visible at the call site. Mount prefixes
 * are resolved the same way, by following `.use('/path', router)` from `apiV1` down.
 */

export const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const featuresDir = path.join(srcDir, 'features');
export const routesDir = path.join(srcDir, 'routes');

// Routers with no org in context (account-level, public, webhooks) or on the platform tree,
// where `checkPermission` must never appear. Matched against the path relative to features/.
export const UNGATED_ROUTERS = [
  /^auth\//,
  /^me\//,
  /^mfa\//,
  /^fx\//,
  /^mpn\//,
  /\.platform\.routes\.ts$/,
  /^org-invites\/org-invites\.neutral\.routes\.ts$/,
  // The UOM list is read by any signed-in user and a unit is requested by any member of the org,
  // through either face — permissions are per face, and these routes have none (see the file).
  /^uom\/uom\.neutral\.routes\.ts$/,
  // The packaging list is read by any signed-in user — one list for every org, no permission key.
  /^packaging\/packaging\.neutral\.routes\.ts$/,
  // The MSL levels are a published standard — reading them needs a signed-in user, nothing more.
  /^msl\/msl\.neutral\.routes\.ts$/,
  // Document kinds read the same from either face and need only a signed-in user — see the file.
  /^document-kind\/document-kind\.neutral\.routes\.ts$/,
  // Asking for a catalogue entry needs membership in the org and nothing more — see the file.
  /^catalogue-requests\/catalogue-request\.neutral\.routes\.ts$/,
  /^payments\/payment\.webhook\.routes\.ts$/,
  // The permission APIs gate themselves: any member for the catalogue, requireOwner per route
  // for access editing — a permission key there would let access be granted to grant access.
  /^permissions\//,
];

// Individual account-level routes that share a file with org-scoped ones.
export const UNGATED_ROUTES = new Set([
  'organizations/organizations.routes.ts POST /',
  // Feedback: any member of the org may send it, on either face — see the route file.
  'submissions/submissions.routes.ts POST /',
]);

export const ROUTE_CALL = /(\w+)\.(get|post|put|patch|delete)\(\s*'([^']*)'/g;
// Routes name keys through the PERMISSIONS constant, so the match captures the member path
// (`ASSEMBLY_QUOTE.CREATE`); callers resolve it against the real object. `loadFaceMemberships`
// is the admin console's gate: the same key, checked on each face the org holds.
export const PERMISSION_CALL =
  /(?:checkPermission|loadFaceMemberships)\(\s*PERMISSIONS\.(\w+)\.(\w+)\s*(,\s*\{\s*legacyOwnerOnly:\s*true\s*\})?/g;

export const listRouteFiles = (dir: string = featuresDir): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listRouteFiles(full);
    return entry.name.endsWith('.routes.ts') ? [full] : [];
  });

/** A features-relative path with forward slashes, e.g. `iqc/iqc.routes.ts`. */
export const featureRelative = (file: string): string =>
  path.relative(featuresDir, file).split(path.sep).join('/');

export const isUngatedRouter = (relative: string): boolean =>
  UNGATED_ROUTERS.some((pattern) => pattern.test(relative));

/** The source of one call, from its name to the matching close paren. */
export const callBody = (source: string, start: number): string => {
  let depth = 0;
  for (let i = source.indexOf('(', start); i < source.length; i++) {
    if (source[i] === '(') depth++;
    else if (source[i] === ')' && --depth === 0) return source.slice(start, i + 1);
  }
  return source.slice(start);
};

/** The top-level arguments of a call body (`x.use('/a', mw(), r)` -> ["'/a'", 'mw()', 'r']). */
const splitArgs = (body: string): string[] => {
  const inner = body.slice(body.indexOf('(') + 1, body.lastIndexOf(')'));
  const args: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let current = '';
  for (const ch of inner) {
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch;
    else if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) depth--;
    else if (ch === ',' && depth === 0) {
      args.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) args.push(current.trim());
  return args;
};

const joinPath = (prefix: string, suffix: string): string => {
  const joined = `${prefix}/${suffix}`.replace(/\/+/g, '/');
  return joined.length > 1 ? joined.replace(/\/$/, '') : joined;
};

/**
 * Every mount prefix of every router, keyed by node id: the exported name for an exported
 * router (they are unique across the codebase), `file#name` for a file-local one such as each
 * portal's `orgScoped`.
 */
export const resolveMountPrefixes = (): Map<string, string[]> => {
  const files = [
    path.join(routesDir, 'index.ts'),
    path.join(routesDir, 'customer', 'index.ts'),
    path.join(routesDir, 'vendor', 'index.ts'),
    ...listRouteFiles(),
  ];
  const edges: { parent: string; child: string; mount: string }[] = [];

  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    const locals = new Set(
      [...source.matchAll(/(?<!export )const (\w+) = Router\(/g)].map((m) => m[1]),
    );
    const nodeId = (name: string) => (locals.has(name) ? `${file}#${name}` : name);

    for (const match of source.matchAll(/(\w+)\.use\(/g)) {
      const args = splitArgs(callBody(source, match.index));
      const child = args.at(-1);
      if (!child || !/^\w+$/.test(child)) continue;
      const mount = /^'([^']*)'$/.exec(args[0] ?? '')?.[1] ?? '';
      edges.push({ parent: nodeId(match[1]), child: nodeId(child), mount });
    }
  }

  const prefixes = new Map<string, string[]>([['apiV1', ['/api/v1']]]);
  const queue = ['apiV1'];
  while (queue.length > 0) {
    const parent = queue.shift() as string;
    for (const edge of edges.filter((e) => e.parent === parent)) {
      const known = prefixes.get(edge.child) ?? [];
      const added = (prefixes.get(parent) ?? [])
        .map((p) => joinPath(p, edge.mount))
        .filter((p) => !known.includes(p));
      if (added.length === 0) continue;
      prefixes.set(edge.child, [...known, ...added]);
      queue.push(edge.child);
    }
  }
  return prefixes;
};

export type ScannedRoute = {
  file: string;
  relative: string;
  method: string;
  path: string;
  // Offset of the `router.method(` call in the file, for inserting a gate.
  index: number;
  gates: { resource: string; action: string; legacyOwnerOnly: boolean }[];
  // `/api/v1/customer/orgs/:orgId/iqc/tasks`-style full paths, one per mount.
  fullPaths: string[];
  ownerRouter: boolean;
};

/** Every route call in every feature route file, with its gates and full mounted paths. */
export const scanRoutes = (): ScannedRoute[] => {
  const prefixes = resolveMountPrefixes();
  return listRouteFiles().flatMap((file) => {
    const source = readFileSync(file, 'utf8');
    const relative = featureRelative(file);
    const ownerRouter = /\.use\([^)]*\brequireOwner\b/.test(source);
    const locals = new Set(
      [...source.matchAll(/(?<!export )const (\w+) = Router\(/g)].map((m) => m[1]),
    );
    return [...source.matchAll(ROUTE_CALL)].map((match) => {
      const [, router, method, routePath] = match;
      const node = locals.has(router) ? `${file}#${router}` : router;
      return {
        file,
        relative,
        method: method.toUpperCase(),
        path: routePath,
        index: match.index,
        gates: [...callBody(source, match.index).matchAll(PERMISSION_CALL)].map((g) => ({
          resource: g[1],
          action: g[2],
          legacyOwnerOnly: Boolean(g[3]),
        })),
        fullPaths: (prefixes.get(node) ?? []).map((p) => joinPath(p, routePath)),
        ownerRouter,
      };
    });
  });
};
