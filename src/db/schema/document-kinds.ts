import { sql } from 'drizzle-orm';
import {
  check,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  DOCUMENT_KIND_CODE_MAX_LENGTH,
  DOCUMENT_KIND_DESCRIPTION_MAX_LENGTH,
  DOCUMENT_KIND_NAME_MAX_LENGTH,
} from '../../shared/constants/constants.js';
import { documentKindStatus } from './enums.js';
import { memberships } from './identity.js';

/**
 * A document's kind, frozen onto the `documents` row when the file is labelled — the same
 * reasoning as the packaging and UOM snapshots on a quote: a kind withdrawn later must not
 * change what an existing file reads as, and a read must not need a join to say it.
 */
export type DocumentKindSnapshot = {
  id: string;
  code: string;
  name: string;
};

/**
 * global_document_kinds — the platform-wide list a file is labelled from: BOM, Gerber, KYC,
 * Banking, Certification, …
 *
 * One list for every organization and both faces, written only by the platform, read by anyone
 * signed in (the upload picker and the Documents filter). `documents.kind` holds the code — what
 * the filter matches — and `documents.kind_snapshot` the frozen `{ id, code, name }`.
 *
 * There is no delete. A kind leaves the picker by `status = 'disabled'`, and every file already
 * labelled with it keeps reading the same, from its snapshot.
 */
export const globalDocumentKinds = pgTable(
  'global_document_kinds',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    // snake_case, derived from the name on create and frozen after it: files are filtered by it.
    code: text('code').notNull(),

    // What a person reads: 'Test report', 'KYC'.
    name: text('name').notNull(),

    // The help line under the picker option: which papers belong here.
    description: text('description'),

    status: documentKindStatus('status').notNull().default('active'),

    // NULL for the seed's own rows; the platform member who added the rest.
    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // One code names exactly one kind, and it is what every labelled file is filtered by.
    unique('uq_global_document_kinds_code').on(t.code),
    // One display name, case-insensitively: a second 'Banking' is the first entered twice.
    uniqueIndex('uq_global_document_kinds_name_lower').on(sql`lower(${t.name})`),
    // The code's shape, enforced in the database because files are filtered by it: lower-case
    // alphanumeric words joined by single underscores.
    check(
      'global_document_kinds_code_chk',
      sql`${t.code} ~ '^[a-z0-9]+(_[a-z0-9]+)*$' AND char_length(${t.code}) <= ${sql.raw(String(DOCUMENT_KIND_CODE_MAX_LENGTH))}`,
    ),
    // Bounded and non-blank, against the same constants the request schemas validate with.
    check(
      'global_document_kinds_name_chk',
      sql`char_length(${t.name}) BETWEEN 1 AND ${sql.raw(String(DOCUMENT_KIND_NAME_MAX_LENGTH))} AND ${t.name} = btrim(${t.name})`,
    ),
    check(
      'global_document_kinds_description_chk',
      sql`${t.description} IS NULL OR char_length(${t.description}) <= ${sql.raw(String(DOCUMENT_KIND_DESCRIPTION_MAX_LENGTH))}`,
    ),
    // The picker: the live kinds.
    index('idx_global_document_kinds_status').on(t.status),
  ],
);

export type GlobalDocumentKindRow = typeof globalDocumentKinds.$inferSelect;
