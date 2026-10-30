import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
// Type-only: the Zod schema is the one definition of what an SOP document holds, and a second
// copy of the type here would be a second thing to keep in step with it.
import type { AssemblySopDocument } from '../../features/boxbuild/boxbuild.sop.schema.js';
import type { BoxBuildAssemblySopEventKind } from '../../shared/constants/constants.js';
import { memberships, organizations } from './identity.js';
import { boxbuildProjects } from './projects.js';

/**
 * Box build ASSEMBLY SOPs — the manufacturing SOP a vendor writes for a customer's box build: one
 * per (project, vendor org), held as two copies.
 *
 * `data` is the vendor's working copy, saved whole and read only by that vendor org. `issued_*`
 * is the copy the vendor has issued to the customer — the only part of the row a customer read
 * touches. Issuing copies the working copy across; withdrawing clears it; a save never touches
 * it, so the customer keeps reading what was issued while the vendor works on the next revision.
 */
export const boxbuildAssemblySops = pgTable(
  'boxbuild_assembly_sops',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // The customer's box build project. Cascades: the SOP has no meaning without it.
    projectId: uuid('project_id')
      .notNull()
      .references(() => boxbuildProjects.id, { onDelete: 'cascade' }),
    // The VENDOR org whose SOP this is — the tenant every vendor read is scoped by.
    vendorOrgId: uuid('vendor_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),

    title: text('title').notNull(),
    // The working copy's `document.code`, kept beside it so a header never parses the document.
    docCode: text('doc_code').notNull(),
    // Counts saves: every save of the working copy is a new revision, and the optimistic
    // concurrency token the next save presents.
    revision: integer('revision').notNull().default(1),
    data: jsonb('data').$type<AssemblySopDocument>().notNull(),

    // The issued copy. All four are set together by an issue and cleared together by a
    // withdraw. The title is copied too: a rename after issuing is an unissued change, and the
    // customer must not see it before it is issued.
    issuedTitle: text('issued_title'),
    issuedData: jsonb('issued_data').$type<AssemblySopDocument>(),
    issuedRevision: integer('issued_revision'),
    issuedAt: timestamp('issued_at', { withTimezone: true }),

    // Set null on delete: a departed member must not take the record with them.
    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    updatedByMembershipId: uuid('updated_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    issuedByMembershipId: uuid('issued_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    // When the working copy was last saved; issuing and withdrawing leave it alone.
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // One SOP per vendor per project. Also the index every read uses (project first).
    unique('uq_boxbuild_assembly_sops_project_vendor').on(t.projectId, t.vendorOrgId),
    check('boxbuild_assembly_sops_revision_positive', sql`${t.revision} >= 1`),
    // An SOP can only have been issued at a revision it has already reached.
    check(
      'boxbuild_assembly_sops_issued_revision_range',
      sql`${t.issuedRevision} IS NULL OR ${t.issuedRevision} BETWEEN 1 AND ${t.revision}`,
    ),
    // Issued whole or not at all, so a customer read can never meet half an issued copy.
    check(
      'boxbuild_assembly_sops_issued_complete',
      sql`(${t.issuedData} IS NULL) = (${t.issuedRevision} IS NULL) AND (${t.issuedData} IS NULL) = (${t.issuedAt} IS NULL) AND (${t.issuedData} IS NULL) = (${t.issuedTitle} IS NULL)`,
    ),
  ],
);

/**
 * boxbuild_assembly_sop_events — the append-only history of the SOPs above, written in the same
 * transaction as each change (the house pattern; there is no `audit_log` table).
 *
 * `sop_id` is deliberately NOT a foreign key: a `deleted` event describes an SOP that no longer
 * exists, and a cascade would erase the very row recording that it went — the reason
 * `boxbuild_costing_events.sheet_id` is not one either. The project FK does cascade: a deleted
 * project takes its SOP history with it.
 */
export const boxbuildAssemblySopEvents = pgTable(
  'boxbuild_assembly_sop_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sopId: uuid('sop_id').notNull(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => boxbuildProjects.id, { onDelete: 'cascade' }),
    vendorOrgId: uuid('vendor_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    actorMembershipId: uuid('actor_membership_id').references(() => memberships.id, {
      onDelete: 'set null',
    }),
    kind: text('kind').$type<BoxBuildAssemblySopEventKind>().notNull(),
    // The SOP's revision when the event happened (after it, for a save).
    revision: integer('revision').notNull(),
    // What the event needs to be read later: whether a save created the SOP, the revision an
    // issue replaced. Never the document itself.
    payload: jsonb('payload').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // One SOP's timeline, oldest first.
    index('idx_boxbuild_assembly_sop_events_sop').on(t.sopId, t.createdAt),
    index('idx_boxbuild_assembly_sop_events_project').on(t.projectId, t.vendorOrgId),
  ],
);

export type BoxBuildAssemblySopRow = typeof boxbuildAssemblySops.$inferSelect;
export type NewBoxBuildAssemblySop = typeof boxbuildAssemblySops.$inferInsert;
export type BoxBuildAssemblySopEventRow = typeof boxbuildAssemblySopEvents.$inferSelect;
export type NewBoxBuildAssemblySopEvent = typeof boxbuildAssemblySopEvents.$inferInsert;
