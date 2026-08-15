import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  timestamp,
  uuid,
  unique,
  foreignKey,
} from 'drizzle-orm/pg-core';
import { DEFAULT_PAYMENT_TERM } from '../../shared/constants/constants.js';
import { memberships, organizations } from './identity.js';
import { projectType } from './enums.js';

/**
 * Shared project identity: org, kind, creator, and timestamps.
 * Kind-specific data stays in detail tables; shared records reference this table.
 */
export const projects = pgTable(
  'projects',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    type: projectType('type').notNull(),
    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_projects_org').on(t.orgId),
    // Counting or scoping an org's projects by kind is the only access path that
    // doesn't already start from a known id, so org+type is the pair worth indexing.
    index('idx_projects_org_type').on(t.orgId, t.type),
    // Redundant as a key — `id` is already unique on its own — and that is exactly
    // the point: a detail table that keeps its own copy of org_id points a COMPOSITE
    // FK at this pair, so Postgres rejects any detail row claiming an owner its
    // parent doesn't have. Without this there is nothing for such an FK to reference.
    unique('uq_projects_id_org').on(t.id, t.orgId),
  ],
);

/**
 * cs_projects — a component-sourcing project created from a BOM.
 *
 * The kind-specific half of a `projects` row: `id` is the parent's id, not a fresh
 * uuid, so one project has one identity whichever kind it is. Flat, queryable
 * fields are columns; the conditional/polymorphic groups (certification,
 * production, alternate) are stored as jsonb and validated by Zod at the boundary
 * (see component-sourcing.schema.ts). The BOM link lives on `bom_files.project_id`
 * (a project can have one or more BOM files).
 */
export const csProjects = pgTable(
  'cs_projects',
  {
    // PK = FK: supplied by the caller from the parent `projects` row it details.
    // The FK itself is declared composite in the table config below.
    id: uuid('id').primaryKey(),
    // Denormalized from the parent so every tenant-scoped read stays single-table;
    // the composite FK below is what keeps the copy honest.
    orgId: uuid('org_id').notNull(),
    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    name: text('name').notNull(),
    boardsCount: integer('boards_count').notNull(),
    description: text('description'),
    preferredPaymentTerms: smallint('preferred_payment_terms')
      .notNull()
      .default(DEFAULT_PAYMENT_TERM),
    certification: jsonb('certification').notNull(), // { required, type? }
    production: jsonb('production').notNull(), // { stage, ... }
    alternate: jsonb('alternate').notNull(), // { acceptable, suggestion? }
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // The link to the supertype. Composite on purpose: matching (id, org_id)
    // against the parent's unique (id, org_id) is what makes the denormalized
    // org_id unfalsifiable rather than merely conventional. Cascades, so a deleted
    // project takes its component-sourcing detail with it.
    foreignKey({
      columns: [t.id, t.orgId],
      foreignColumns: [projects.id, projects.orgId],
      name: 'cs_projects_project_fk',
    }).onDelete('cascade'),
    index('idx_cs_projects_org').on(t.orgId),
    // Trigram GIN indexes for the projects-list substring search (name ILIKE
    // '%q%' OR description ILIKE '%q%'). A leading wildcard can't use a btree, so
    // trigram is what makes the search index-backed. Separate per column so the OR
    // can BitmapOr the two. Requires the pg_trgm extension (enabled in 0023).
    index('idx_cs_projects_name_trgm').using('gin', sql`${t.name} gin_trgm_ops`),
    index('idx_cs_projects_description_trgm').using(
      'gin',
      sql`${t.description} gin_trgm_ops`,
    ),
  ],
);

export const assemblyProjects = pgTable(
  'assembly_projects',
  {
    // PK = FK. See the note above: one id for the project, whatever kind it is.
    // The FK itself is declared composite in the table config below.
    // Note todo (at the time of project creation) : here id is not random, it will be coming from parent projects table
    id: uuid('id').primaryKey(),
    orgId: uuid('org_id').notNull(),
    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),

    name: text('name').notNull(),
    description: text('description'),
    // Board quantity is NOT a column here (unlike cs_projects): the form groups it
    // under Assembly Configuration, so it lives in that jsonb group. If assembly
    // BOM quoting ever lands, CLAIM_SQL has to read it as
    // (assembly_configuration->>'boardsCount')::int rather than a plain column.
    buildType: text('build_type'),
    assembledPcbDeliveryLeadTime: text('assembled_pcb_delivery_lead_time'),

    // --- Zod-validated jsonb groups, one per remaining wizard section ---------
    componentAndBomDetails: jsonb('component_and_bom_details').notNull(),
    assemblyConfiguration: jsonb('assembly_configuration').notNull(),
    testingQualityAndInspection: jsonb('testing_quality_and_inspection').notNull(),
    packagingAndLogistics: jsonb('packaging_and_logistics').notNull(),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // The link to the supertype. Composite on purpose: matching (id, org_id) against
    // the parent's unique (id, org_id) is what makes the denormalized org_id
    // unfalsifiable rather than merely conventional. Cascades, so a deleted project
    // takes its assembly detail with it.
    foreignKey({
      columns: [t.id, t.orgId],
      foreignColumns: [projects.id, projects.orgId],
      name: 'assembly_projects_project_fk',
    }).onDelete('cascade'),
    index('idx_assembly_projects_org').on(t.orgId),
    // Redundant as a key (id is already unique on its own) — and that's the point: an
    // assembly-specific detail table (e.g. assembly_quotes) points a COMPOSITE FK at this
    // pair so its denormalized org_id can't claim an owner the project doesn't have, AND the
    // quote can't attach to a non-assembly project. Mirrors uq_projects_id_org.
    unique('uq_assembly_projects_id_org').on(t.id, t.orgId),

    index('idx_assembly_projects_name_trgm').using('gin', sql`${t.name} gin_trgm_ops`),
    index('idx_assembly_projects_description_trgm').using(
      'gin',
      sql`${t.description} gin_trgm_ops`,
    ),
  ],
);
