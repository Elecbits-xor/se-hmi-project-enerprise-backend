import type {
  GroupRow,
  PermissionDetailRow,
  PermissionSourceRow,
} from './permissions.repository.js';
import type {
  EffectivePermissions,
  GroupNode,
  PermissionGroup,
  PermissionNode,
} from './permissions.schema.js';

/**
 * Pure row -> response mappers for the permissions feature. No I/O: the service does the five
 * loads and hands the rows here, which is what keeps the tree builder testable without a
 * database and stops it issuing a query per node.
 */

/** The permission-to-routes map, keyed by permission key.
 *
 * `routes` is informational — the authoritative mapping is the `checkPermission(key)` call in
 * each route file, so this exists only so the admin UI can say what a permission covers. It is
 * deliberately not a table: a route that moves would leave a stale row nobody would notice,
 * whereas this is read at build time from the same constant the routes use.
 */
export type RouteMap = ReadonlyMap<string, readonly string[]>;

/** What the tree builder needs: the rows, already loaded, plus the lookup maps. */
export interface HierarchyInput {
  groups: readonly GroupRow[];
  permissions: readonly PermissionDetailRow[];
  groupChildren: readonly { parentGroupId: string; childGroupId: string }[];
  groupPermissions: readonly { groupId: string; permissionId: string }[];
  dependencies: readonly { permissionId: string; dependsOnPermissionId: string }[];
  routes: RouteMap;
  /**
   * Groups still built into the forest (so a held `standard-access` expands to ticks) but the
   * client must not render them as folders — see `HIDDEN_GROUP_KEYS`.
   */
  hiddenGroupKeys: ReadonlySet<string>;
}

const toPermissionNode = (
  row: PermissionDetailRow,
  dependsOn: ReadonlyMap<string, string[]>,
  routes: RouteMap,
): PermissionNode => ({
  id: row.id,
  key: row.key,
  // The catalogue has no separate display name for a permission, so the description carries
  // the human text and the name is derived from the key's action half.
  name: titleCase(row.action),
  type: 'permission',
  resource: row.resource,
  action: row.action,
  description: row.description ?? '',
  routes: [...(routes.get(row.key) ?? [])],
  dependsOn: dependsOn.get(row.id) ?? [],
});

/** `accept-quote` -> `Accept Quote`. The catalogue stores kebab actions; the UI wants words. */
const titleCase = (slug: string): string =>
  slug
    .split('-')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');

/**
 * Builds the nested group forest an owner picks access from.
 *
 * Top-level means "not a child of any system group we loaded" — a group nested under a system
 * group appears only inside its parent. Custom groups are always top-level too, with what they
 * include shown inside them as well as in its usual place. A child shared by several parents is emitted under each of them, so
 * the result is a tree even though the underlying graph is a DAG; the UI needs somewhere to
 * show it under every parent that includes it.
 *
 * `seen` guards the descent rather than trusting the data: the seed validator rejects cycles
 * and the resolver's CTE terminates on one, but this function recurses, so a cycle introduced
 * through the custom-group API would otherwise be an infinite descent at request time.
 */
export const buildHierarchy = (input: HierarchyInput): GroupNode[] => {
  const { groups, permissions, groupChildren, groupPermissions, dependencies } = input;

  // Hidden groups stay in the map so a member who holds Standard Access still expands to
  // ticks. They are omitted from the top-level forest; the client indexes them from
  // `groups` if present. We keep them IN the returned roots so the editor can expand a
  // stored `standard-access` id, and the UI filters them from checkboxes.
  const groupById = new Map(groups.map((g) => [g.id, g]));
  const permissionById = new Map(permissions.map((p) => [p.id, p]));

  // Dependency edges are stored by id but exposed as KEYS: the UI matches them against the
  // permission nodes' `key`, and a key is stable across environments where ids need not be.
  const dependsOnKeys = new Map<string, string[]>();
  for (const { permissionId, dependsOnPermissionId } of dependencies) {
    const dependency = permissionById.get(dependsOnPermissionId);
    if (!dependency) continue;
    const existing = dependsOnKeys.get(permissionId);
    if (existing) existing.push(dependency.key);
    else dependsOnKeys.set(permissionId, [dependency.key]);
  }

  const childIdsByGroup = new Map<string, string[]>();
  const nestedGroupIds = new Set<string>();
  for (const { parentGroupId, childGroupId } of groupChildren) {
    const parent = groupById.get(parentGroupId);
    if (!parent || !groupById.has(childGroupId)) continue;
    // Hidden parents must not swallow catalogue folders (Standard Access is a flat bundle of
    // permissions, not a parent of Documents). Skip nesting from a hidden group.
    if (input.hiddenGroupKeys.has(parent.key)) continue;
    // Only a SYSTEM parent takes a group off the top level. A custom group (a role template)
    // including `BOM` is a bundle an owner made, not the catalogue's structure — letting it
    // nest `BOM` would make the catalogue's own section disappear the moment a template used it.
    if (parent.orgId === null) nestedGroupIds.add(childGroupId);
    const existing = childIdsByGroup.get(parentGroupId);
    if (existing) existing.push(childGroupId);
    else childIdsByGroup.set(parentGroupId, [childGroupId]);
  }

  const permissionIdsByGroup = new Map<string, string[]>();
  for (const { groupId, permissionId } of groupPermissions) {
    if (!groupById.has(groupId)) continue;
    const existing = permissionIdsByGroup.get(groupId);
    if (existing) existing.push(permissionId);
    else permissionIdsByGroup.set(groupId, [permissionId]);
  }

  const buildNode = (group: GroupRow, seen: ReadonlySet<string>): GroupNode => {
    const path = new Set(seen).add(group.id);

    const childGroups = (childIdsByGroup.get(group.id) ?? [])
      .filter((id) => !path.has(id))
      .map((id) => groupById.get(id))
      .filter((g): g is GroupRow => g !== undefined)
      .map((g) => buildNode(g, path));

    const childPermissions = (permissionIdsByGroup.get(group.id) ?? [])
      .map((id) => permissionById.get(id))
      .filter((p): p is PermissionDetailRow => p !== undefined)
      .map((p) => toPermissionNode(p, dependsOnKeys, input.routes));

    return {
      id: group.id,
      key: group.key,
      name: group.name,
      type: 'group',
      description: group.description ?? '',
      scope: group.orgId === null ? 'system' : 'custom',
      orgId: group.orgId,
      // Groups before permissions so a mixed group reads as sections then leaves; each half
      // keeps the repository's ordering (name for groups, key for permissions).
      children: [...childGroups, ...childPermissions],
    };
  };

  return groups
    .filter((g) => !nestedGroupIds.has(g.id))
    .map((g) => buildNode(g, new Set()));
};

/**
 * A role template with its STORED selection: the groups and permissions it holds directly,
 * taken from the edge rows loaded for a batch of groups. Nothing below the first level is
 * expanded — that is what a PATCH sends back, and what the editor's tree re-derives from.
 */
export const toPermissionGroup = (
  group: GroupRow,
  groupChildren: readonly { parentGroupId: string; childGroupId: string }[],
  groupPermissions: readonly { groupId: string; permissionId: string }[],
): PermissionGroup => ({
  id: group.id,
  key: group.key,
  name: group.name,
  description: group.description ?? '',
  groupIds: groupChildren
    .filter((edge) => edge.parentGroupId === group.id)
    .map((edge) => edge.childGroupId),
  permissionIds: groupPermissions
    .filter((held) => held.groupId === group.id)
    .map((held) => held.permissionId),
});

/**
 * Folds the provenance rows into one entry per permission key.
 *
 * The SQL returns a row per (permission, source) because one key legitimately has several
 * reasons — a group AND a dependency, or two groups. Merging happens here rather than in SQL
 * so the response shape stays a list of keys with their reasons, which is what the admin UI
 * renders.
 */
export const toEffectivePermissions = (
  membershipId: string,
  isOwner: boolean,
  rows: readonly PermissionSourceRow[],
  permissionKeyById: ReadonlyMap<string, string>,
): EffectivePermissions => {
  const byKey = new Map<string, EffectivePermissions['permissions'][number]>();

  for (const row of rows) {
    let entry = byKey.get(row.key);
    if (!entry) {
      entry = { key: row.key, sources: [] };
      byKey.set(row.key, entry);
    }

    if (row.source === 'group' && row.viaGroupId) {
      entry.sources.push({
        type: 'group',
        groupId: row.viaGroupId,
        // The group is the one the MEMBERSHIP holds, not the nested group that happens to
        // carry the permission: that is the row an owner can actually untick.
        groupName: row.viaGroupName ?? row.viaGroupId,
      });
    } else if (row.source === 'direct') {
      entry.sources.push({ type: 'inline' });
    } else if (row.source === 'dependency' && row.viaPermissionId) {
      // `requiredBy` is a KEY, matching how `dependsOn` reads in the hierarchy. An id here
      // would make the UI join two shapes to say the same thing.
      const requiredBy = permissionKeyById.get(row.viaPermissionId);
      if (requiredBy) entry.sources.push({ type: 'dependency', requiredBy });
    }
  }

  return { membershipId, isOwner, permissions: [...byKey.values()] };
};
