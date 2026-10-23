import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { routeMapFor } from '../features/permissions/permissions.constants.js';
import {
  parsePermissionSeed,
  type PermissionSeed,
} from '../features/permissions/seed/permission-seed.js';
import {
  ORG_FACES,
  STANDARD_ACCESS_GROUP_KEY,
  type OrgFace,
} from '../shared/constants/constants.js';
import { PERMISSIONS } from '../shared/constants/permissions.js';
import { UNGATED_ROUTES, isUngatedRouter, scanRoutes, srcDir } from './lib/route-scan.js';

/**
 * CLI: bring the permission system up to date with the routes.
 *   npm run sync:permissions              everything: files, validation and the database
 *   npm run sync:permissions -- --dry-run print the plan, change nothing
 *   npm run sync:permissions -- --no-db   files and validation only
 *   npm run sync:permissions -- --frontend ../path/to/frontend
 *
 * Finds every org-scoped route with no gate (a new feature, a new endpoint) and:
 *
 *  1. derives a `resource:action` key for it — `iqc/iqc.routes.ts POST /tasks/:id/approve`
 *     becomes `iqc-task:approve` (see `deriveKey`; `KEY_OVERRIDES` pins a name by hand);
 *  2. adds the permission to `permission-seed.json`, filed in a group per resource (nested in
 *     a group per feature), with a dependency on the resource's `view`, and in Standard Access —
 *     an ungated route was open to every member, so existing members keep exactly that;
 *  3. inserts `checkPermission(PERMISSIONS.X.Y)` into the route file;
 *  4. regenerates `PERMISSIONS` (backend and frontend) from the seed, and adds the route to the
 *     informational route map in `permissions.constants.ts`;
 *  5. formats what it touched and runs `validate:permissions`;
 *  6. brings the database along: `db:migrate`, then `db:seed-permissions` (upserts the catalogue;
 *     existing Standard Access members pick the new keys up there), then
 *     `db:backfill-permissions` (Standard Access for any member holding no access at all).
 *
 * It is the one command to run after adding routes: nothing else needs running by hand.
 *
 * Existing keys, groups and descriptions are never renamed or moved — the script only adds.
 * Review the generated descriptions and group placement in the seed diff; they are a starting
 * point, not prose anyone chose.
 */

// ── Naming rules ───────────────────────────────────────────────────────────────────────────

/**
 * Hand-picked keys for routes the heuristic would name badly, by `<file> <METHOD> <path>`.
 * Checked before derivation, so it also pins a name that should survive a path rename.
 */
const KEY_OVERRIDES: Record<string, string> = {
  'iqc/iqc.routes.ts POST /tasks/generate-from-grn': 'iqc-task:create',
  // One rule resource over all five storage levels; the preview is part of making a change.
  'facilities/storage.routes.ts GET /category-rules': 'storage-rule:view',
  'facilities/storage.routes.ts PUT /category-rules': 'storage-rule:update',
  'facilities/storage.routes.ts POST /category-rules/preview': 'storage-rule:update',
  // The vendor's reads of the buyer's two payment keys — same names on both faces.
  'payments/payment.vendor.routes.ts GET /project/:projectId': 'payment:view',
  'payments/payment.vendor.routes.ts GET /receipts/:id': 'receipt:view',
};

// Verb segments that are really edits or reads, not a capability of their own.
const ACTION_ALIASES: [RegExp, string][] = [
  [/^(toggle-active|activate|deactivate|enable|disable)$/, 'update'],
  [/^generate(-.+)?$/, 'create'],
];

// Written in upper case wherever a resource is turned into a name or description.
const ACRONYMS = new Set([
  'iqc',
  'aql',
  'grn',
  'bom',
  'po',
  'pi',
  'rfq',
  'pnp',
  'oms',
  'gst',
]);

/**
 * Where a NEW feature's group goes in the tree, by feature folder: the key suffix of an existing
 * top-level group on the same face. A feature not listed becomes a top-level group itself.
 */
const FEATURE_PARENT_GROUP: Record<string, string> = {
  iqc: 'receiving',
};

// Optional nicer copy for a new feature's group than the generated one.
const FEATURE_GROUP_COPY: Record<string, { name: string; description: string }> = {
  iqc: {
    name: 'Quality Control (IQC)',
    description:
      'Incoming quality control: settings, sampling plans, checklists, failure reasons and inspection tasks.',
  },
};

// ── CLI flags ──────────────────────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
const isDryRun = args.includes('--dry-run');
const shouldSyncDb = !args.includes('--no-db');
const backendRoot = path.resolve(srcDir, '..');
const frontendArg = args[args.indexOf('--frontend') + 1];
const frontendRoot = path.resolve(
  backendRoot,
  args.includes('--frontend') && frontendArg
    ? frontendArg
    : '../xor-enterprise-frontend-demo',
);

// ── Helpers ────────────────────────────────────────────────────────────────────────────────

const singular = (word: string): string => {
  if (/ies$/.test(word)) return word.replace(/ies$/, 'y');
  if (/(ss|us)$/.test(word)) return word;
  return word.replace(/s$/, '');
};
const plural = (word: string): string => {
  if (/[^aeiou]y$/.test(word)) return word.replace(/y$/, 'ies');
  if (/(s|x|ch|sh)$/.test(word)) return `${word}es`;
  return `${word}s`;
};
const wordsOf = (slug: string): string[] =>
  slug.split('-').map((w) => (ACRONYMS.has(w) ? w.toUpperCase() : w));
const titleCase = (words: string[]): string =>
  words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
const pluralWords = (slug: string): string[] => {
  const words = wordsOf(slug);
  const last = words.length - 1;
  words[last] = ACRONYMS.has(words[last].toLowerCase())
    ? words[last]
    : plural(words[last]);
  return words;
};
// Plain code-unit order, not locale order: the constant files are sorted this way, and a
// locale compare skips `-`/`_` and would reshuffle `inward` against `inward-discrepancy`.
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const constName = (slug: string): string => slug.replace(/-/g, '_').toUpperCase();
const idPart = (slug: string): string => slug.replace(/-/g, '_');

const readText = (file: string) => {
  const raw = readFileSync(file, 'utf8');
  return { text: raw.replace(/\r\n/g, '\n'), eol: raw.includes('\r\n') ? '\r\n' : '\n' };
};
const writeText = (file: string, text: string, eol: string) =>
  writeFileSync(file, eol === '\n' ? text : text.replace(/\n/g, eol));

/**
 * `resource:action` for an ungated route. The resource is the first static path segment
 * (singular, prefixed with the feature so `iqc` + `/tasks` is `iqc-task`), or the feature
 * itself when the path starts at an id. The action is the method, unless the path ends in a
 * verb segment (`/:id/approve`), which then names it. Reads are always `view`.
 */
const deriveKey = (feature: string, method: string, routePath: string): string => {
  const segments = routePath.split('/').filter(Boolean);
  const statics = segments.filter((s) => !s.startsWith(':'));
  const startsAtId = segments.length > 0 && segments[0].startsWith(':');

  const featureSlug = singular(feature);
  let resource = featureSlug;
  let verbs = statics;
  if (!startsAtId && statics.length > 0) {
    const head = singular(statics[0]);
    resource =
      head === featureSlug || head.startsWith(`${featureSlug}-`)
        ? head
        : `${featureSlug}-${head}`;
    verbs = statics.slice(1);
  }

  let action: string;
  if (method === 'GET') action = 'view';
  else if (method === 'DELETE') action = 'delete';
  else if (verbs.length > 0) action = verbs[verbs.length - 1];
  else action = method === 'POST' ? 'create' : 'update';

  for (const [pattern, alias] of ACTION_ALIASES) {
    if (pattern.test(action)) action = alias;
  }
  return `${resource}:${action}`;
};

const VERBS: Record<string, string> = {
  view: 'view',
  create: 'create',
  update: 'edit',
  delete: 'delete',
};
const verbOf = (action: string): string => VERBS[action] ?? action.split('-').join(' ');
const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

// "Approve IQC tasks." — a starting point for the seed's description, meant to be reviewed.
const describe = (resource: string, action: string): string =>
  sentence(`${verbOf(action)} ${pluralWords(resource).join(' ')}.`);

// "View, create and edit IQC checklists." — for a new resource group.
const describeGroup = (resource: string, actions: string[]): string => {
  const verbs = actions.map(verbOf);
  const list =
    verbs.length > 1 ? `${verbs.slice(0, -1).join(', ')} and ${verbs.at(-1)}` : verbs[0];
  return sentence(`${list} ${pluralWords(resource).join(' ')}.`);
};

// ── 1. Scan ────────────────────────────────────────────────────────────────────────────────

type Planned = { face: OrgFace; key: string; method: string; fullPath: string };

const routes = scanRoutes();
const ungated: { route: (typeof routes)[number]; key: string; faces: OrgFace[] }[] = [];
const gatedEntries: Planned[] = [];
const unmounted: string[] = [];

const facesOf = (fullPaths: string[]) =>
  ORG_FACES.filter((face) =>
    fullPaths.some((p) => p.startsWith(`/api/v1/${face}/orgs/:orgId`)),
  );

for (const route of routes) {
  const label = `${route.relative} ${route.method} ${route.path}`;
  if (isUngatedRouter(route.relative) || UNGATED_ROUTES.has(label) || route.ownerRouter) {
    continue;
  }
  const faces = facesOf(route.fullPaths);
  if (route.gates.length === 0) {
    if (faces.length === 0) {
      unmounted.push(label);
      continue;
    }
    const feature = route.relative.split('/')[0];
    ungated.push({
      route,
      key: KEY_OVERRIDES[label] ?? deriveKey(feature, route.method, route.path),
      faces,
    });
  } else if (route.gates.length === 1) {
    const { resource, action } = route.gates[0];
    const key = (PERMISSIONS as Record<string, Record<string, string> | undefined>)[
      resource
    ]?.[action];
    if (!key) continue; // validate:permissions reports it
    for (const face of faces) {
      for (const fullPath of route.fullPaths.filter((p) =>
        p.startsWith(`/api/v1/${face}/`),
      )) {
        gatedEntries.push({ face, key, method: route.method, fullPath });
      }
    }
  }
}

// ── 2. Seed ────────────────────────────────────────────────────────────────────────────────

const seedFile = path.join(srcDir, 'features/permissions/seed/permission-seed.json');
const seedText = readText(seedFile);
const seed = JSON.parse(seedText.text) as PermissionSeed;

const permId = (face: OrgFace, key: string) => {
  const [resource, action] = key.split(':');
  return `perm_${face}_${idPart(resource)}_${idPart(action)}`;
};
const groupByKey = (face: OrgFace, key: string) =>
  seed.permissionGroups.find((g) => g.portalType === face && g.key === key);
const hasPermission = (face: OrgFace, key: string) =>
  seed.permissions.some((p) => p.portalType === face && p.key === key);

const addedPermissions: string[] = [];
const addedGroups: string[] = [];

const ensureGroup = (
  face: OrgFace,
  key: string,
  name: string,
  description: string,
  parentKey?: string,
): string => {
  const existing = groupByKey(face, key);
  if (existing) return existing.id;
  const id = `grp_${idPart(key)}`;
  seed.permissionGroups.push({
    id,
    key,
    name,
    portalType: face,
    orgId: null,
    description,
  });
  addedGroups.push(`${face} ${key} (${name})`);
  const parent = parentKey ? groupByKey(face, parentKey) : undefined;
  if (parent)
    seed.permissionGroupChildren.push({ parentGroupId: parent.id, childGroupId: id });
  return id;
};

const parentOf = (face: OrgFace, feature: string): string | undefined =>
  FEATURE_PARENT_GROUP[feature] ? `${face}-${FEATURE_PARENT_GROUP[feature]}` : undefined;

/** The group a new permission of `resource` goes in: where its siblings already are, else a new one. */
const groupForResource = (face: OrgFace, feature: string, resource: string): string => {
  const siblingIds = new Set(
    seed.permissions
      .filter((p) => p.portalType === face && p.resource === resource)
      .map((p) => p.id),
  );
  const siblingGroup = seed.permissionGroupPermissions.find(
    (link) =>
      siblingIds.has(link.permissionId) &&
      !seed.permissionGroups.some(
        (g) => g.id === link.groupId && g.key === STANDARD_ACCESS_GROUP_KEY,
      ),
  );
  if (siblingGroup) return siblingGroup.groupId;

  const featureSlug = singular(feature);
  const featureKey = `${face}-${feature}`;
  const resourceKey = `${face}-${resource}`;
  // The feature's own group, unless the resource IS the feature (`grn` in `grn/`).
  const nests = resource !== featureSlug;
  if (nests) {
    const copy = FEATURE_GROUP_COPY[feature] ?? {
      name: titleCase(wordsOf(feature)),
      description: `Everything in ${titleCase(wordsOf(feature))}.`,
    };
    ensureGroup(face, featureKey, copy.name, copy.description, parentOf(face, feature));
  }
  const shortName = resource.startsWith(`${featureSlug}-`)
    ? resource.slice(featureSlug.length + 1)
    : resource;
  const actions = [
    ...new Set(
      ungated
        .filter((u) => u.key.startsWith(`${resource}:`) && u.faces.includes(face))
        .map((u) => u.key.split(':')[1]),
    ),
  ];
  return ensureGroup(
    face,
    resourceKey,
    titleCase(pluralWords(nests ? shortName : resource)),
    describeGroup(resource, actions),
    nests ? featureKey : parentOf(face, feature),
  );
};

for (const { route, key, faces } of ungated) {
  const [resource, action] = key.split(':');
  const feature = route.relative.split('/')[0];
  for (const face of faces) {
    if (hasPermission(face, key)) continue;
    const id = permId(face, key);
    seed.permissions.push({
      id,
      key,
      resource,
      action,
      portalType: face,
      description: describe(resource, action),
    });
    addedPermissions.push(`${face} ${key}`);
    seed.permissionGroupPermissions.push({
      groupId: groupForResource(face, feature, resource),
      permissionId: id,
    });
    // Ungated routes were open to every member, so Standard Access keeps granting them.
    const standard = groupByKey(face, STANDARD_ACCESS_GROUP_KEY);
    if (standard)
      seed.permissionGroupPermissions.push({ groupId: standard.id, permissionId: id });
  }
}

// Every non-view action needs its resource's view — you can't approve a task you can't open.
for (const permission of seed.permissions) {
  if (!addedPermissions.includes(`${permission.portalType} ${permission.key}`)) continue;
  if (permission.action === 'view') continue;
  const view = seed.permissions.find(
    (p) =>
      p.portalType === permission.portalType && p.key === `${permission.resource}:view`,
  );
  if (view) {
    seed.permissionDependencies.push({
      permissionId: permission.id,
      dependsOnPermissionId: view.id,
    });
  }
}

// Throws with every problem if the result is incoherent, before anything is written.
parsePermissionSeed(seed);

// ── 3. Route map ───────────────────────────────────────────────────────────────────────────

const routeMaps: Record<OrgFace, Map<string, string[]>> = {
  customer: new Map([...routeMapFor('customer')].map(([k, v]) => [k, [...v]])),
  vendor: new Map([...routeMapFor('vendor')].map(([k, v]) => [k, [...v]])),
};
const planned: Planned[] = [
  ...gatedEntries,
  ...ungated.flatMap(({ route, key, faces }) =>
    faces.flatMap((face) =>
      route.fullPaths
        .filter((p) => p.startsWith(`/api/v1/${face}/`))
        .map((fullPath) => ({ face, key, method: route.method, fullPath })),
    ),
  ),
];
const addedRoutes: string[] = [];
for (const { face, key, method, fullPath } of planned) {
  const entry = `${method} ${fullPath}`;
  const list = routeMaps[face].get(key) ?? [];
  if (list.includes(entry)) continue;
  routeMaps[face].set(key, [...list, entry].sort());
  addedRoutes.push(`${face} ${key} <- ${entry}`);
}

// ── Report ─────────────────────────────────────────────────────────────────────────────────

console.log(`Ungated org routes: ${ungated.length}`);
for (const { route, key, faces } of ungated) {
  console.log(
    `  ${route.relative} ${route.method} ${route.path}  ->  ${key}  [${faces.join(', ')}]`,
  );
}
if (unmounted.length > 0) {
  console.log(
    `Skipped (not mounted under /orgs/:orgId, add to UNGATED_ROUTERS if intended):`,
  );
  for (const label of unmounted) console.log(`  ${label}`);
}
console.log(`New permissions: ${addedPermissions.length}`);
for (const p of addedPermissions) console.log(`  + ${p}`);
console.log(`New groups: ${addedGroups.length}`);
for (const g of addedGroups) console.log(`  + ${g}`);
console.log(`Route map additions: ${addedRoutes.length}`);
for (const r of addedRoutes) console.log(`  + ${r}`);

if (isDryRun) {
  console.log('\nDry run: nothing written.');
  process.exit(0);
}
if (ungated.length === 0 && addedRoutes.length === 0) {
  console.log('\nAlready in sync.');
}

// ── 4. Write ───────────────────────────────────────────────────────────────────────────────

const touched: string[] = [];

// Seed JSON — same two-space layout it was written in.
if (addedPermissions.length > 0 || addedGroups.length > 0) {
  writeText(seedFile, `${JSON.stringify(seed, null, 2)}\n`, seedText.eol);
  touched.push(seedFile);
}

// Route files: the gate goes first, straight after the path, like every gated route.
const byFile = new Map<string, typeof ungated>();
for (const item of ungated)
  byFile.set(item.route.file, [...(byFile.get(item.route.file) ?? []), item]);
for (const [file, items] of byFile) {
  const { text: original, eol } = readText(file);
  let text = original;
  // Offsets were taken from the CRLF-normalised-or-not source; re-find each call instead.
  for (const { route, key } of items.sort((a, b) => b.route.index - a.route.index)) {
    const [resource, action] = key.split(':');
    const gate = `checkPermission(PERMISSIONS.${constName(resource)}.${constName(action)})`;
    const call = new RegExp(
      `(\\w+\\.${route.method.toLowerCase()}\\(\\s*'${route.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'\\s*,)`,
    );
    text = text.replace(call, `$1 ${gate},`);
  }
  if (!/\bcheckPermission\b[^;]*from '[^']*authorize\.js'/.test(text)) {
    text = text.replace(
      /import \{([^}]*)\} from '([^']*middleware\/authorize\.js)';/,
      (_m, names: string, from: string) =>
        `import { checkPermission, ${names.trim()} } from '${from}';`,
    );
  }
  if (!text.includes('shared/constants/permissions.js')) {
    const relative = path
      .relative(path.dirname(file), path.join(srcDir, 'shared/constants/permissions.js'))
      .split(path.sep)
      .join('/');
    text = text.replace(
      /(import \{[^}]*\} from '[^']*middleware\/authorize\.js';\n)/,
      `$1import { PERMISSIONS } from '${relative}';\n`,
    );
  }
  writeText(file, text, eol);
  touched.push(file);
}

// Backend PERMISSIONS — regenerated from the seed so the two can't drift.
const catalogueKeys = [...new Set(seed.permissions.map((p) => p.key))].sort();
const byResource = new Map<string, string[]>();
for (const key of catalogueKeys) {
  const [resource] = key.split(':');
  byResource.set(resource, [...(byResource.get(resource) ?? []), key]);
}
{
  const file = path.join(srcDir, 'shared/constants/permissions.ts');
  const { text, eol } = readText(file);
  const body = [...byResource]
    .sort(([a], [b]) => byText(constName(a), constName(b)))
    .map(
      ([resource, keys]) =>
        `  ${constName(resource)}: {\n${keys
          .map((k) => `    ${constName(k.split(':')[1])}: '${k}',`)
          .join('\n')}\n  },`,
    )
    .join('\n');
  const next = text.replace(
    /export const PERMISSIONS = \{[\s\S]*?\n\} as const;/,
    `export const PERMISSIONS = {\n${body}\n} as const;`,
  );
  if (next !== text) {
    writeText(file, next, eol);
    touched.push(file);
  }
}

// Route map — the informational list the access tree shows per permission.
if (addedRoutes.length > 0) {
  const file = path.join(srcDir, 'features/permissions/permissions.constants.ts');
  const { text, eol } = readText(file);
  const faceBlock = (face: OrgFace) =>
    `  ${face}: {\n${[...routeMaps[face]]
      .sort(([a], [b]) => byText(a, b))
      .map(([key, list]) => `    '${key}': [${list.map((r) => `'${r}'`).join(', ')}],`)
      .join('\n')}\n  },`;
  const next = text.replace(
    /(const ROUTES_BY_FACE: [^=]+= \{\n)[\s\S]*?\n\};/,
    `$1${ORG_FACES.map(faceBlock).join('\n')}\n};`,
  );
  writeText(file, next, eol);
  touched.push(file);
}

// Frontend PERMISSIONS — flat `RESOURCE_ACTION`, one blank line between resources, and a note
// on keys that exist on one face only.
const frontendConstants = path.join(
  frontendRoot,
  'src/constants/Common/permissions/permissions.constants.ts',
);
const frontendTouched: string[] = [];
if (existsSync(frontendConstants)) {
  const { text, eol } = readText(frontendConstants);
  const facesByKey = new Map<string, Set<string>>();
  for (const p of seed.permissions) {
    facesByKey.set(p.key, (facesByKey.get(p.key) ?? new Set()).add(p.portalType));
  }
  const body = [...byResource]
    .sort(([a], [b]) => byText(`${a}:`, `${b}:`))
    .map(([resource, keys]) =>
      keys
        .map((k) => {
          const faces = facesByKey.get(k) ?? new Set();
          const note = faces.size === 1 ? ` // ${[...faces][0]} only` : '';
          return `  ${constName(resource)}_${constName(k.split(':')[1])}: '${k}',${note}`;
        })
        .join('\n'),
    )
    .join('\n\n');
  const next = text.replace(
    /export const PERMISSIONS = \{[\s\S]*?\n\} as const satisfies Record<string, string>;/,
    `export const PERMISSIONS = {\n${body}\n} as const satisfies Record<string, string>;`,
  );
  if (next !== text) {
    writeText(frontendConstants, next, eol);
    frontendTouched.push(frontendConstants);
  }
} else {
  console.log(
    `\nFrontend not found at ${frontendRoot}; pass --frontend <path> to update it.`,
  );
}

// ── 5. Format, validate, seed ──────────────────────────────────────────────────────────────

// One command string through the shell (npx/npm are .cmd shims on Windows); every argument
// here is a path this script built or a fixed word, never user input.
const run = (command: string, commandArgs: string[], cwd: string): boolean =>
  spawnSync([command, ...commandArgs].join(' '), { cwd, stdio: 'inherit', shell: true })
    .status === 0;

const tsTouched = touched.filter((f) => f.endsWith('.ts'));
if (tsTouched.length > 0)
  run('npx', ['prettier', '--write', ...tsTouched.map((f) => `"${f}"`)], backendRoot);
if (frontendTouched.length > 0) {
  run(
    'npx',
    ['prettier', '--write', ...frontendTouched.map((f) => `"${f}"`)],
    frontendRoot,
  );
}

console.log('\nUpdated files:');
for (const file of [...touched, ...frontendTouched]) console.log(`  ${file}`);

console.log('\nValidating route permissions…');
if (!run('npx', ['tsx', 'src/scripts/validate-route-permissions.ts'], backendRoot)) {
  console.error('Validation failed after sync — review the changes above.');
  process.exit(1);
}

/*
 * The database, in the order each step needs the one before: the tables exist (migrate), the
 * catalogue is in them (seed — Standard Access members get new keys here, through the group),
 * and every member with no access at all holds Standard Access (backfill). All three are
 * idempotent, so running this on an already-synced DB is a no-op.
 */
const DB_STEPS: { script: string; label: string }[] = [
  { script: 'db:migrate', label: 'Applying migrations' },
  { script: 'db:seed-permissions', label: 'Seeding the permission tables' },
  {
    script: 'db:backfill-permissions',
    label: 'Giving Standard Access to members with none',
  },
];

if (shouldSyncDb) {
  for (const step of DB_STEPS) {
    console.log(`\n${step.label} (${step.script})…`);
    if (!run('npm', ['run', step.script], backendRoot)) {
      console.error(
        `${step.script} failed. The files are updated; fix the DB connection and re-run sync:permissions.`,
      );
      process.exit(1);
    }
  }
  console.log(
    '\nPermissions are in sync: routes, seed, constants, frontend and database.',
  );
} else {
  console.log('\nSkipped the database (--no-db). Re-run without it to apply.');
}
