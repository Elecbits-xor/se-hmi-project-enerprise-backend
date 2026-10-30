import { permissionGroups } from '../../db/schema/index.js';

/**
 * Static facts about the permission catalogue that no table holds: group keys the editor
 * hides, how role-template keys are built, and the columns template reads select.
 */

/**
 * Group keys the access editor must not show as folders.
 *
 * `standard-access` is still in the hierarchy payload so a member who holds it expands to
 * ticks on the real folders (Documents, RFQ, …). Hiding the folder itself avoids a second
 * "everything" checkbox beside those groups.
 */
export const HIDDEN_GROUP_KEYS: ReadonlySet<string> = new Set(['standard-access']);

/**
 * Prefix on every role template's key (`Procurement Lead` -> `custom-procurement-lead`).
 *
 * It keeps a template from ever taking a system group's key, which matters beyond tidiness:
 * `HIDDEN_GROUP_KEYS` hides groups BY KEY, so a template named "Standard Access" would otherwise
 * vanish from the tree.
 */
export const TEMPLATE_KEY_PREFIX = 'custom-';

/** Length of the random suffix a template name with nothing sluggable in it gets instead. */
export const TEMPLATE_KEY_FALLBACK_LENGTH = 8;

/** The group columns the repository's template reads select, as `GroupRow`. */
export const GROUP_FIELDS = {
  id: permissionGroups.id,
  key: permissionGroups.key,
  name: permissionGroups.name,
  orgId: permissionGroups.orgId,
  description: permissionGroups.description,
};

/**
 * A permission key: `resource:action`, both lower-kebab. The seed checks every key against it,
 * and that the key is exactly its stored halves — the key is what route code names a
 * permission by, so a mismatch would let a route's key and the row it points at diverge.
 */
export const PERMISSION_KEY_PATTERN =
  /^[a-z0-9]+(?:-[a-z0-9]+)*:[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Most ids sent in one `IN (...)` list. Queries over every membership of an org are split into
 * batches of this size, so the parameter list stays bounded however large the org grows.
 */
export const QUERY_BATCH_SIZE = 500;

/** A lower-kebab slug: a permission's resource or action, or a system group's key. */
export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
