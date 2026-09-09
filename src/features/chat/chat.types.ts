/**
 * The identity of one chat_threads row, shaped exactly like the table's own discriminated
 * columns (see db/schema/chat.ts): which of the three relations, plus only the org column(s)
 * that kind actually uses. `projectId` is common to all three since every kind is project-scoped.
 *
 * This is what `findThread` looks a row up by and `appendMessage` upserts against — building it
 * is the one place a caller has to get right which columns matter for its kind; everything
 * downstream (the repository's WHERE, its ON CONFLICT target) is derived from it mechanically.
 */
export type ChatThreadKey =
  | { kind: 'customer_vendor'; projectId: string; vendorOrgId: string }
  | { kind: 'platform_customer'; projectId: string; platformOrgId: string }
  | {
      kind: 'platform_vendor';
      projectId: string;
      vendorOrgId: string;
      platformOrgId: string;
    };

/**
 * Which portal a caller is asking FROM, for the endpoints that don't already know (listing
 * threads, the unread badge). This is a coarser thing than `ChatThreadKey`: a key names one
 * specific thread, a `ChatSide` names "my own org, on this face" — the column that must match
 * for a `chat_threads` row to belong to the caller at all. `orgId` is:
 *
 *   customer   the caller's own org (they own the project)
 *   vendor     the caller's own org (an invited vendor)
 *   platform   the resolved platform org (never a caller-supplied id — see chat.service.ts)
 */
export type ChatSide =
  | { kind: 'customer'; orgId: string }
  | { kind: 'vendor'; orgId: string }
  | { kind: 'platform'; orgId: string };
