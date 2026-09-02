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
