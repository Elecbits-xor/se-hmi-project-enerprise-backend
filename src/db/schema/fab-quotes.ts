import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { memberships, organizations } from './identity.js';
import { fabProjects } from './projects.js';

/**
 * Pricing for a fabrication project: one quote RUN, and one row per source that was
 * asked. The pair mirrors `bom_quote_lines` / `bom_quote_offers` in quotes.ts, which
 * is this repo's established answer to "several candidate prices, one chosen, keep the
 * losers and the failures".
 *
 * Both tables denormalize the CUSTOMER `project_id` + `org_id` and composite-FK them to
 * `fab_projects (id, org_id)`, exactly as the assembly quote tables do: the tenant becomes
 * unfalsifiable, AND a fab quote can only ever attach to a fab project. Pointing at the
 * `projects` supertype instead would have allowed a fab quote onto an assembly project.
 *
 * There is deliberately no fab equivalent of `supplier_offers` (the TTL price cache).
 * That cache earns its place because its key — (component, source) — recurs across
 * thousands of BOM lines. A fab cache key would be the entire board configuration, which
 * two customers essentially never share, so it would be a cache that only ever writes.
 * Repeat-quote protection lives on `fab_vendor_quotes.valid_until` instead — per SOURCE,
 * since each vendor sets its own window and a re-quote should only re-ask the ones whose
 * price has actually lapsed. See docs/15 §9.5.
 */

/**
 * fab_quotes — one quote run for a project: which sources were asked, how the run turned
 * out, and which answer the customer is being shown.
 *
 * No money lives here. The platform takes no cut of a fabrication order — it earns by
 * being a vendor itself, through the default Elecbits relationship — so there is no markup,
 * fee or tax to layer on top, and the price the customer sees is the one the chosen vendor
 * gave. That price, its currency and how long it holds all sit on `fab_vendor_quotes`,
 * beside the source that quoted it. Should the platform ever price on its own account, the
 * customer-facing total belongs here rather than on a vendor's row.
 *
 * There is no status column either. The run's outcome — pending / completed / partial /
 * failed — is entirely a function of its children: whether any is still awaiting a reply,
 * and how many carry a `reason` instead of a price. Stored, it would be a second copy that
 * drifts the moment a vendor RFQ is finally answered, since that write touches the child.
 * `bom_quote_lines` makes the same call: it holds the CHOICE and nothing else, and the
 * outcome falls out of its offers. The API still exposes `status`, computed on read.
 *
 * A re-quote INSERTs a new row rather than mutating this one, so price history is free
 * and the newest row is the current quote. Hence no unique constraint on project_id.
 */
export const fabQuotes = pgTable(
  'fab_quotes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id').notNull(),
    // The CUSTOMER org (project owner), denormalized for tenant-scoped reads without
    // joining up through the project. NOT the vendor — that is
    // fab_vendor_quotes.quoted_by_org_id. Kept honest by the composite FK below.
    orgId: uuid('org_id').notNull(),

    // The quote reflected to the customer. Circular FK -> fab_vendor_quotes.id; set null
    // so deleting a vendor row clears the pick rather than blocking it. One FK instead of
    // an is_selected flag per row makes exactly-one-selected structural.
    selectedVendorQuoteId: uuid('selected_vendor_quote_id').references(
      (): AnyPgColumn => fabVendorQuotes.id,
      { onDelete: 'set null' },
    ),

    // Who asked for this run. The project's created_by covers the first quote; a re-quote
    // months later is often someone else, and only this records it. The counterpart to
    // submitted_by on the vendor row: who ASKED here, who ANSWERED there.
    requestedByMembershipId: uuid('requested_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.projectId, t.orgId],
      foreignColumns: [fabProjects.id, fabProjects.orgId],
      name: 'fab_quotes_project_fk',
    }).onDelete('cascade'),
    index('idx_fab_quotes_org').on(t.orgId),
    // The GET path: newest quote for a project. Both keys descending so the index
    // serves the ORDER BY directly; id breaks a same-millisecond tie.
    index('idx_fab_quotes_project_created').on(t.projectId, t.createdAt, t.id),
  ],
);

/**
 * fab_vendor_quotes — one row per source ASKED, including the ones that failed.
 *
 * A source that errored gets a row with `reason` set and `total_price` NULL, so "we
 * asked JLCPCB and it timed out" stays reproducible instead of looking like we never
 * asked. A vendor RFQ still awaiting a reply is the same idea in another dimension: a
 * row with `responded_at` NULL.
 *
 * Two ways a price arrives, distinguished by `source`:
 *   an API provider  — we fetched it; request_params + response are filled on insert
 *   'vendor'         — an organization in this system priced it; a person submitted it
 */
export const fabVendorQuotes = pgTable(
  'fab_vendor_quotes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    quoteId: uuid('quote_id')
      .notNull()
      .references((): AnyPgColumn => fabQuotes.id, { onDelete: 'cascade' }),

    projectId: uuid('project_id').notNull(), // denormalized (customer project)
    // The CUSTOMER org again (tenant scope) — see the two-orgs note below.
    orgId: uuid('org_id').notNull(),

    // jlcpcb | nextpcb | pcbway | vendor. TEXT, not a pg enum, for the same reason as
    // supplier_offers.source: a new provider should be a data change plus a mapper.
    source: text('source').notNull(),

    /**
     * The two identity columns, and why they are named differently.
     *
     * This row already carries `org_id` — the CUSTOMER whose tenant scope it lives in.
     * `quoted_by_org_id` is a different organization entirely: the VENDOR who priced it.
     * Both are organizations.id, so a neutral name like `source_id` would leave the two
     * indistinguishable at the call site, and confusing them in a WHERE clause is a
     * cross-tenant leak rather than a cosmetic bug.
     *
     * The names are deliberately NOT a matched pair: an org quotes (it is the commercial
     * party bound to the price) and a person submits (a data-entry act). They can even
     * belong to different orgs — an Elecbits admin may record a price on a vendor's
     * behalf — so `submitted_by_org_id` would imply an invariant that does not hold.
     *
     * RESTRICT, not cascade: a quote must stay attributable, so an org that has priced
     * something cannot be deleted out from under its own quote.
     */
    quotedByOrgId: uuid('quoted_by_org_id').references(() => organizations.id, {
      onDelete: 'restrict',
    }),
    submittedByMembershipId: uuid('submitted_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),

    // --- The exchange. API sources only; NULL on a vendor-submitted price. ---
    requestParams: jsonb('request_params'), // exactly what we sent
    response: jsonb('response'), // the vendor's raw payload, frozen
    // NULL = a real price. Otherwise a FAB_QUOTE_FAILURE_REASONS code; the terminal vs
    // transient split is what re-quote logic keys on.
    reason: text('reason'),

    // --- The price -----------------------------------------------------------
    // Extracted from `response` for comparison and sorting. NULL whenever reason is set.
    totalPrice: numeric('total_price'),
    currency: text('currency'),
    leadTimeDays: integer('lead_time_days'),
    // How long THIS source's price holds, and so the re-quote gate: inside the window
    // serve the stored price instead of asking again. Per source because each sets its
    // own window — an API provider may hold for days where a vendor RFQ holds for weeks —
    // and because a lapsed source should be re-asked without re-asking the others.
    // NULL when there is no price to qualify (reason is set).
    validUntil: timestamp('valid_until', { withTimezone: true }),
    // NULL = still awaiting a reply (a vendor RFQ). An API row is complete on insert, so
    // it is stamped immediately.
    respondedAt: timestamp('responded_at', { withTimezone: true }),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.projectId, t.orgId],
      foreignColumns: [fabProjects.id, fabProjects.orgId],
      name: 'fab_vendor_quotes_project_fk',
    }).onDelete('cascade'),
    index('idx_fab_vendor_quotes_quote').on(t.quoteId),
    index('idx_fab_vendor_quotes_org').on(t.orgId),
    index('idx_fab_vendor_quotes_quoted_by_org').on(t.quotedByOrgId),

    // A vendor price has an org behind it; an API price does not. One structural rule
    // instead of a three-way "exactly one of these" check.
    check(
      'fab_vendor_quotes_vendor_org',
      sql`(${t.source} = 'vendor') = (${t.quotedByOrgId} IS NOT NULL)`,
    ),

    // One attempt per source per run. Two constraints because Postgres treats NULLs as
    // distinct in a unique index: this one covers vendor rows...
    unique('uq_fab_vendor_quotes_source').on(t.quoteId, t.source, t.quotedByOrgId),
    // ...and this one stops two JLCPCB rows in the same run, which the above would allow
    // (both have quoted_by_org_id NULL, so they never collide).
    uniqueIndex('uq_fab_vendor_quotes_api_source')
      .on(t.quoteId, t.source)
      .where(sql`${t.quotedByOrgId} IS NULL`),
  ],
);
