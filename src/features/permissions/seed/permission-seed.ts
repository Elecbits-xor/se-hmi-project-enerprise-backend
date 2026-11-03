import { z } from '../../../shared/zod.js';
import { ORG_FACES } from '../../../shared/constants/constants.js';
import seedJson from './permission-seed.json' with { type: 'json' };

/**
 * The SYSTEM permission catalogue: every permission, group, hierarchy edge and dependency
 * that ships with the product, plus the validation that guards it.
 *
 * The JSON is imported rather than read from disk so the compiler resolves it (a typo in the
 * path fails the build, not the deploy) and `tsc` copies it into `dist/` beside this module —
 * the Docker image ships `dist/` only, so a file read from the repo root wouldn't be there.
 *
 * Validation runs at import time rather than inside a loader, because importing the catalogue is
 * what proves it coherent — every consumer gets that guarantee. A malformed catalogue is a
 * build-time mistake, so it fails as loudly and as early as possible rather than mid-deploy.
 *
 * **Nothing imports this today.** `db:seed-permissions`, which loaded it into the catalogue
 * tables, has been removed and not replaced. The file stays because it IS the catalogue — the
 * source of truth a replacement loader will read — and because the validation above is the only
 * thing still checking that the JSON is coherent.
 *
 * Only system rows live here — `orgId` is always null. Custom, org-owned groups are created
 * through the API and the seed must never touch them.
 */

// System groups and permissions exist on the two org faces only. The platform tree gates on
// portal membership, not on permissions, so a 'platform' row here would be unreachable.
const seedPortalType = z.enum(ORG_FACES);

// `resource:action`, both lower-kebab. The halves are stored split as well (the resolver
// filters on them), and the schema below checks the two agree — the key is what route code
// names a permission by, so a mismatch would let a route's key and the row it points at
// diverge silently.
const permissionKeyPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*:[a-z0-9]+(?:-[a-z0-9]+)*$/;
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const seedPermissionSchema = z
  .object({
    id: z.string().min(1),
    key: z.string().regex(permissionKeyPattern),
    resource: z.string().regex(slugPattern),
    action: z.string().regex(slugPattern),
    portalType: seedPortalType,
    description: z.string().min(1),
  })
  .refine((p) => p.key === `${p.resource}:${p.action}`, {
    message: 'key must be exactly `resource:action`',
  });

const seedGroupSchema = z.object({
  id: z.string().min(1),
  key: z.string().regex(slugPattern),
  name: z.string().min(1),
  portalType: seedPortalType,
  // Not `.nullable()`: a system group is defined by having no org, and an org id here would
  // hand every tenant a group belonging to one of them.
  orgId: z.null(),
  description: z.string().min(1),
});

const seedSchema = z.object({
  permissions: z.array(seedPermissionSchema).nonempty(),
  permissionGroups: z.array(seedGroupSchema).nonempty(),
  permissionGroupChildren: z
    .array(
      z.object({ parentGroupId: z.string().min(1), childGroupId: z.string().min(1) }),
    )
    .nonempty(),
  permissionGroupPermissions: z
    .array(z.object({ groupId: z.string().min(1), permissionId: z.string().min(1) }))
    .nonempty(),
  permissionDependencies: z
    .array(
      z.object({
        permissionId: z.string().min(1),
        dependsOnPermissionId: z.string().min(1),
      }),
    )
    .nonempty(),
});

export type PermissionSeed = z.infer<typeof seedSchema>;
export type SeedPermission = PermissionSeed['permissions'][number];
export type SeedPermissionGroup = PermissionSeed['permissionGroups'][number];

/**
 * Depth-first cycle search over `edges`. Returns the offending path (`a -> b -> a`) or null.
 *
 * Both the hierarchy and the dependency graph need this and neither may contain a cycle: the
 * resolver's recursive CTE terminates on one (UNION dedupes), but the hierarchy BUILDER
 * recurses, so a cycle in the seed would be an infinite descent at request time.
 */
const findCycle = (edges: readonly [string, string][]): string[] | null => {
  const adjacency = new Map<string, string[]>();
  for (const [from, to] of edges) {
    const next = adjacency.get(from);
    if (next) next.push(to);
    else adjacency.set(from, [to]);
  }

  // 'open' is the current DFS path (a repeat means a cycle); 'closed' is everything already
  // proven acyclic, so a node shared by many parents is walked once, not once per parent.
  const open = new Set<string>();
  const closed = new Set<string>();
  const path: string[] = [];

  const walk = (node: string): string[] | null => {
    if (closed.has(node)) return null;
    if (open.has(node)) return [...path.slice(path.indexOf(node)), node];

    open.add(node);
    path.push(node);
    for (const next of adjacency.get(node) ?? []) {
      const cycle = walk(next);
      if (cycle) return cycle;
    }
    path.pop();
    open.delete(node);
    closed.add(node);
    return null;
  };

  for (const node of adjacency.keys()) {
    const cycle = walk(node);
    if (cycle) return cycle;
  }
  return null;
};

/**
 * Everything the database's own constraints can't catch before the rows are written:
 * duplicate natural keys, dangling references, cross-portal links and cycles.
 *
 * The DB does enforce most of these once the rows land (unique indexes, foreign keys, the
 * no-self-edge checks), but a failure there arrives as a constraint name mid-transaction.
 * Checking first names the exact row and reason, and — for the portal and cycle rules, which
 * no constraint expresses — is the only thing standing between a bad file and a catalogue
 * that resolves wrongly for every org.
 */
const collectSeedProblems = (seed: PermissionSeed): string[] => {
  const problems: string[] = [];

  const permissionsById = new Map(seed.permissions.map((p) => [p.id, p]));
  const groupsById = new Map(seed.permissionGroups.map((g) => [g.id, g]));

  if (permissionsById.size !== seed.permissions.length) {
    problems.push('permissions: duplicate id');
  }
  if (groupsById.size !== seed.permissionGroups.length) {
    problems.push('permissionGroups: duplicate id');
  }

  // The DB's uniqueness is on (key, portal_type) — the same key on the two portals is two
  // different capabilities on purpose, so only the pair may not repeat.
  const permissionKeys = new Set(seed.permissions.map((p) => `${p.portalType}:${p.key}`));
  if (permissionKeys.size !== seed.permissions.length) {
    problems.push('permissions: duplicate (key, portalType)');
  }
  const groupKeys = new Set(seed.permissionGroups.map((g) => `${g.portalType}:${g.key}`));
  if (groupKeys.size !== seed.permissionGroups.length) {
    problems.push('permissionGroups: duplicate (key, portalType)');
  }

  for (const { parentGroupId, childGroupId } of seed.permissionGroupChildren) {
    const parent = groupsById.get(parentGroupId);
    const child = groupsById.get(childGroupId);
    const edge = `${parentGroupId} -> ${childGroupId}`;
    if (!parent) problems.push(`permissionGroupChildren: unknown parent group (${edge})`);
    if (!child) problems.push(`permissionGroupChildren: unknown child group (${edge})`);
    if (parentGroupId === childGroupId) {
      problems.push(`permissionGroupChildren: self-inclusion (${edge})`);
    }
    if (parent && child && parent.portalType !== child.portalType) {
      problems.push(`permissionGroupChildren: crosses portals (${edge})`);
    }
  }

  for (const { groupId, permissionId } of seed.permissionGroupPermissions) {
    const group = groupsById.get(groupId);
    const permission = permissionsById.get(permissionId);
    const link = `${groupId} -> ${permissionId}`;
    if (!group) problems.push(`permissionGroupPermissions: unknown group (${link})`);
    if (!permission) {
      problems.push(`permissionGroupPermissions: unknown permission (${link})`);
    }
    if (group && permission && group.portalType !== permission.portalType) {
      problems.push(`permissionGroupPermissions: crosses portals (${link})`);
    }
  }

  for (const { permissionId, dependsOnPermissionId } of seed.permissionDependencies) {
    const permission = permissionsById.get(permissionId);
    const dependsOn = permissionsById.get(dependsOnPermissionId);
    const edge = `${permissionId} -> ${dependsOnPermissionId}`;
    if (!permission)
      problems.push(`permissionDependencies: unknown permission (${edge})`);
    if (!dependsOn) problems.push(`permissionDependencies: unknown dependency (${edge})`);
    if (permissionId === dependsOnPermissionId) {
      problems.push(`permissionDependencies: self-dependency (${edge})`);
    }
    if (permission && dependsOn && permission.portalType !== dependsOn.portalType) {
      problems.push(`permissionDependencies: crosses portals (${edge})`);
    }
  }

  const groupCycle = findCycle(
    seed.permissionGroupChildren.map((c) => [c.parentGroupId, c.childGroupId]),
  );
  if (groupCycle) {
    problems.push(`permissionGroupChildren: cycle (${groupCycle.join(' -> ')})`);
  }

  const dependencyCycle = findCycle(
    seed.permissionDependencies.map((d) => [d.permissionId, d.dependsOnPermissionId]),
  );
  if (dependencyCycle) {
    problems.push(`permissionDependencies: cycle (${dependencyCycle.join(' -> ')})`);
  }

  // A permission in no group is reachable only as an inline grant or a dependency. That's
  // legal in the model but almost always means a new permission was added without being
  // filed, and it would be invisible in the hierarchy tree the owner picks from.
  const grouped = new Set(seed.permissionGroupPermissions.map((gp) => gp.permissionId));
  const ungrouped = seed.permissions.filter((p) => !grouped.has(p.id)).map((p) => p.id);
  if (ungrouped.length > 0) {
    problems.push(`permissions: in no group (${ungrouped.join(', ')})`);
  }

  return problems;
};

/**
 * Parses and fully validates the catalogue. Throws with every problem listed at once, so a
 * bad file is fixed in one pass rather than one error per run.
 */
export const parsePermissionSeed = (raw: unknown): PermissionSeed => {
  const parsed = seedSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map(
      (issue) => `${issue.path.join('.')}: ${issue.message}`,
    );
    throw new Error(`Invalid permission seed:\n  ${issues.join('\n  ')}`);
  }

  const problems = collectSeedProblems(parsed.data);
  if (problems.length > 0) {
    throw new Error(`Invalid permission seed:\n  ${problems.join('\n  ')}`);
  }
  return parsed.data;
};

/** The validated system catalogue. Importing this module is what proves it coherent. */
export const permissionSeed: PermissionSeed = parsePermissionSeed(seedJson);
