import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  ORG_TERMS_CONTENT_MAX_LENGTH,
  ORG_TERMS_TITLE_MAX_LENGTH,
} from '../../shared/constants/constants.js';
import { orgTermsKind, orgTermsStatus } from './enums.js';
import { memberships, organizations } from './identity.js';

/**
 * org_terms — the terms & conditions an organization prints on the documents it issues.
 *
 * An org keeps SEVERAL sets and maintains them in its own section: standard terms, terms for a
 * large customer, terms for NRE work. One per kind is marked default, which is what an issue form
 * preselects. A set is chosen BY ID at PO/PI issue and frozen onto the agreement, exactly as a
 * billing profile and a shipping address already are — so wanting different wording for one
 * project means creating a set and naming it, not posting loose text at a document.
 *
 * Deliberately NOT a column on `billing_profiles`, which was the obvious home. A billing profile
 * is a tax identity: an org may hold several (different registrations) while having one set of
 * standing terms, so the text would be duplicated per profile and drift. And an org is both a
 * buyer and a seller — Elecbits raises POs to its vendors and issues PIs to its customers — so it
 * needs purchase terms AND sales terms, which one field on a profile cannot hold. That is what
 * `kind` is for. See note 59 §2.
 */
export const orgTerms = pgTable(
  'org_terms',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),

    /**
     * Which side of a deal this set is printed on: `purchase` on the PO this org raises,
     * `sales` on the PI it issues.
     *
     * Derived from the PORTAL the request arrives through — customer → purchase, vendor → sales —
     * and never sent by the client, so the two cannot contradict each other. Stored as the MEANING
     * rather than as the portal: there is a third portal (`platform`), and staff acting for an org
     * would leave `portal` saying nothing about which kind they meant. The portal is recoverable
     * anyway through `created_by_membership_id → memberships.portal_type`.
     */
    kind: orgTermsKind('kind').notNull(),

    // What the section lists them by, and what heads the printed page.
    title: text('title').notNull(),

    /**
     * The date the set takes effect, as PRINTED on the document — not a versioning mechanism.
     * Versioning would mean append-only rows, and it is not needed: every agreement freezes its
     * own copy, so the record of what a document said lives on the document.
     */
    effectiveDate: date('effective_date'),

    /**
     * The body, as sanitised HTML — it has to carry bold, lists and headings, which plain text
     * cannot.
     *
     * Sanitised when it is STORED, never when it is rendered: this table's create and update are
     * the only paths that accept content (the issue endpoints take an id), so there is exactly one
     * place to get it right. Sanitising at render would put the burden on every renderer, and the
     * browser and the PDF are two of them.
     */
    content: text('content').notNull(),

    // Which set an issue form preselects for this kind. At most one per (org, kind) — see below.
    isDefault: boolean('is_default').notNull().default(false),

    /**
     * Retirement, not deletion. An agreement frozen against a set still names it, and the section
     * is a working list rather than an archive, so a set leaves the picker by being disabled. The
     * same word every other list in the system uses (`docs/00-rules.md` §3).
     */
    status: orgTermsStatus('status').notNull().default('active'),

    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      {
        onDelete: 'set null',
      },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    // The "last updated at" the section shows. Every edit bumps it.
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    /**
     * At most one default per kind, among ACTIVE sets only — the same partial-unique rule
     * `billing_profiles` and `addresses` already use for theirs. Partial rather than plain so
     * retiring a default does not have to clear the flag to stay legal, and so two retired sets
     * that were both once default can coexist.
     */
    uniqueIndex('uq_org_terms_default')
      .on(t.orgId, t.kind)
      .where(sql`${t.isDefault} AND ${t.status} = 'active'`),
    // The section's list: this org's sets of this kind, live ones first.
    index('idx_org_terms_org_kind_status').on(t.orgId, t.kind, t.status),
    // Bounded and non-blank. A title is a list entry; a body that sanitises away to nothing is
    // not a set of terms, and the service refuses it before it reaches here.
    check(
      'org_terms_title_chk',
      sql`char_length(${t.title}) BETWEEN 1 AND ${sql.raw(String(ORG_TERMS_TITLE_MAX_LENGTH))} AND ${t.title} = btrim(${t.title})`,
    ),
    check(
      'org_terms_content_chk',
      sql`char_length(${t.content}) BETWEEN 1 AND ${sql.raw(String(ORG_TERMS_CONTENT_MAX_LENGTH))}`,
    ),
  ],
);

export type OrgTermsRow = typeof orgTerms.$inferSelect;
