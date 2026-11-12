import { sql } from 'drizzle-orm';
import {
  boolean,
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
import {
  DEFAULT_BOM_TYPE,
  DEFAULT_PAYMENT_TERM,
  DEFAULT_PROJECT_LINK_STATUS,
  type BomType,
} from '../../shared/constants/constants.js';
import { memberships, organizations } from './identity.js';
import { projectLinkStatus, projectType } from './enums.js';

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

    /**
     * When this project was first sent to a vendor as an RFQ. NULL until then, never cleared.
     *
     * The edit lock. A project may be reshaped freely while nobody outside the org has seen it,
     * and is frozen the moment one has: vendors quote against a specific BOM at specific
     * quantities, and `bom_quote_offers` freezes pricing against the real order quantity, so a
     * line that moved afterwards leaves a price describing a different order.
     *
     * Stamped by the RFQ **share action** only, never by the Elecbits recipient that every
     * project gets at creation. That auto-add is the platform's default vendor, not a decision
     * the customer has made, and treating it as one would freeze every project the instant it
     * was created.
     *
     * A column rather than "does this project have an `rfq_recipients` row", because the lock
     * has to be one-way: if un-sharing is ever built, removing the last vendor must not make a
     * quoted project editable again.
     */
    sharedAt: timestamp('shared_at', { withTimezone: true }),

    /**
     * Whether Xoro, the AI assistant, is switched on for this project. Off until Elecbits turns
     * it on, project by project, so nobody meets the assistant before it has been tested.
     *
     * On the shared identity rather than a detail table so one flag covers every kind of
     * project, and one read answers for all of them (`GET /me/ask-ai/projects`).
     *
     * It gates the UI only: the widget renders on the pages of a project that has it on. The
     * chat itself is a separate service that never reads this column, so it is a rollout switch,
     * not an access control.
     */
    askAiEnabled: boolean('ask_ai_enabled').notNull().default(false),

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
 * sourcing_projects — a sourcing project created from a BOM: electrical, mechanical or other.
 *
 * The kind-specific half of a `projects` row: `id` is the parent's id, not a fresh
 * uuid, so one project has one identity whichever kind it is. Flat, queryable
 * fields are columns; the conditional/polymorphic groups (certification,
 * production, alternate) are stored as jsonb and validated by Zod at the boundary
 * (see sourcing.schema.ts). The BOM link lives on `bom_files.project_id`
 * (a project can have one or more BOM files).
 */
export const sourcingProjects = pgTable(
  'sourcing_projects',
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
    /*
     * Which kind of BOM this project holds — see `BOM_TYPES`. Decides who prices the lines:
     * `electrical` goes to the distributor APIs, the others are quoted by a vendor.
     *
     * TEXT with a default rather than a pg enum, so a value can be added without a migration and
     * removed at all. Defaulting to `electrical` makes this a no-op for every project that
     * existed before it: they are all electronic BOMs.
     */
    bomType: text('bom_type').notNull().default(DEFAULT_BOM_TYPE).$type<BomType>(),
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
      name: 'sourcing_projects_project_fk',
    }).onDelete('cascade'),
    index('idx_sourcing_projects_org').on(t.orgId),
    // Trigram GIN indexes for the projects-list substring search (name ILIKE
    // '%q%' OR description ILIKE '%q%'). A leading wildcard can't use a btree, so
    // trigram is what makes the search index-backed. Separate per column so the OR
    // can BitmapOr the two. Requires the pg_trgm extension (enabled in 0023).
    index('idx_sourcing_projects_name_trgm').using('gin', sql`${t.name} gin_trgm_ops`),
    index('idx_sourcing_projects_description_trgm').using(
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
    // Board quantity is NOT a column here (unlike sourcing_projects): the form groups it
    // under Assembly Configuration, so it lives in that jsonb group. If assembly
    // BOM quoting ever lands, CLAIM_SQL has to read it as
    // (assembly_configuration->>'boardsCount')::int rather than a plain column.
    buildType: text('build_type'),
    // TODO: put boards count outside the json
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

/**
 * fab_projects — a bare-board PCB fabrication project.
 *
 * Same supertype pattern as the two above. What differs is that almost every field a
 * customer picks depends on the SUBSTRATE: Aluminum has no via covering, Copper's only
 * surface finish is OSP, Flex carries a coverlay and stiffeners nothing else has. So
 * `base_material` is lifted out to a column and acts as the discriminant for all six
 * jsonb groups — one Zod arm per material picks the shape of each group, and because the
 * discriminant lives outside them no group can disagree with another about which
 * material this is (docs/15 §4.0).
 *
 * Two groups are NULLABLE because they are sections some materials simply don't have:
 * Copper/Rogers/Teflon have no edge features, and Aluminum/Copper/Flex have no via
 * choices. NULL states that honestly where `{}` would claim the customer was offered
 * the section and declined every option in it.
 */
export const fabProjects = pgTable(
  'fab_projects',
  {
    // PK = FK. See the note on sourcing_projects: one id per project, whatever kind it is.
    id: uuid('id').primaryKey(),
    orgId: uuid('org_id').notNull(),
    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),

    name: text('name').notNull(),
    description: text('description'),

    // The discriminant for every jsonb group below, and the one project-level fact a
    // dashboard filters on — so a column. TEXT + Zod rather than a pg enum, so adding a
    // seventh substrate is a data change, not a migration.
    baseMaterial: text('base_material').notNull(),
    // How many boards. A column for the same reasons as sourcing_projects.boards_count: it is
    // universal across materials, it is a list field, and quoting multiplies by it.
    pcbQuantity: integer('pcb_quantity').notNull(),
    // prototype | pilot | production. Same column shape as assembly_projects — but the
    // value set IS agreed here, so Zod enforces an enum rather than free text.
    buildType: text('build_type'),

    orderPreferences: jsonb('order_preferences').notNull(),

    // --- Zod-validated jsonb groups, one per form section --------------------
    pcbSpecification: jsonb('pcb_specification').notNull(),

    testingQualityAndIdentification: jsonb(
      'testing_quality_and_identification',
    ).notNull(),

    electricalAndSurface: jsonb('electrical_and_surface').notNull(),

    // Nullable — see the header. Absent, not empty, for the materials that lack them.
    edgeAndMechanical: jsonb('edge_and_mechanical'),

    viasAndDrill: jsonb('vias_and_drill'),

    packagingAndHandling: jsonb('packaging_and_handling').notNull(),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Composite on purpose — the same unfalsifiable-org_id trick as the tables above.
    foreignKey({
      columns: [t.id, t.orgId],
      foreignColumns: [projects.id, projects.orgId],
      name: 'fab_projects_project_fk',
    }).onDelete('cascade'),
    // Redundant as a key — `id` is unique on its own — and that is the point: the quote
    // tables keep their own copy of org_id and point a COMPOSITE FK at this pair, so a quote
    // can neither claim an owner the project doesn't have nor attach to a project of another
    // kind. Mirrors uq_assembly_projects_id_org.
    unique('uq_fab_projects_id_org').on(t.id, t.orgId),
    index('idx_fab_projects_org').on(t.orgId),
    // The dashboard's "FR-4 boards in this org" filter; also serves plain org lookups.
    index('idx_fab_projects_org_material').on(t.orgId, t.baseMaterial),
    index('idx_fab_projects_name_trgm').using('gin', sql`${t.name} gin_trgm_ops`),
    index('idx_fab_projects_description_trgm').using(
      'gin',
      sql`${t.description} gin_trgm_ops`,
    ),
  ],
);

/**
 * boxbuild_projects — a box build project.
 *
 * Same supertype pattern as the other project types.
 */
export const boxbuildProjects = pgTable(
  'boxbuild_projects',
  {
    id: uuid('id').primaryKey(),
    orgId: uuid('org_id').notNull(),
    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    projectName: text('project_name').notNull(),
    description: text('description'),
    industry: text('industry').notNull(),
    boardsCount: integer('boards_count').notNull(),
    totalUnits: integer('total_units').notNull(),
    production: jsonb('production').notNull(),
    // No column default on purpose: the value is defaulted at the Zod boundary
    // (boxbuild.schema.ts) from BOX_BUILD_PAYMENT_TERMS, whose 25% term is not in
    // PAYMENT_TERMS. A column default here would be a second source of truth that
    // silently drifts from it — as it already did, sitting at 30 in an existing
    // database while the schema said 100. NOT NULL still holds; every write supplies it.
    preferredPaymentTerms: smallint('preferred_payment_terms').notNull(),
    estimatedTimeline: text('estimated_timeline'),
    referenceLinks: text('reference_links'),
    contactPerson: text('contact_person'),
    phone: text('phone'),
    email: text('email'),
    ndaRequired: jsonb('nda_required').notNull().default(false),
    // Where the project sits: requirement gathering, then production (see
    // BOX_BUILD_PHASES). The quote states between are derived, not stored. Text + Zod,
    // which is why the production states cost no migration.
    phase: text('phase').notNull().default('PROJECT_CREATED'),
    requirementsSubmittedAt: timestamp('requirements_submitted_at', {
      withTimezone: true,
    }),
    // The boards the customer opted into firmware for. A small ordered set of ints owned
    // entirely by this row, with no attributes of its own, so a join table would be pure
    // ceremony — the same trade chat_messages.attachment_document_ids makes.
    //
    // Project creation writes 1..boards_count, so every board starts selected. An empty
    // array is the answer the customer saved from the picker ("no board needs firmware").
    // The column default stays empty only so a row inserted without the field is valid;
    // it is not the application default. Membership in 1..boards_count is a service rule
    // — no CHECK can compare an array element against another column of the same row.
    firmwareBoardIndexes: integer('firmware_board_indexes')
      .array()
      .notNull()
      .default(sql`ARRAY[]::integer[]`),
    /**
     * The product's bills of materials, as an ordered list of pairs. Each pair is one
     * electronics BOM plus one electro-mechanical BOM (and, under HYBRID sourcing, the
     * customer-supplied half of the electronics BOM).
     *
     * Mirrored from the project-scoped `componentProcurement` section, which is the
     * form that collects them — one set covers every board; the customer adds another
     * set when a board has its own files. Held on this row as well so a project read
     * can render them without joining the section. Written by that section's save, not
     * by a path of their own.
     *
     * An array of `{ electronicBomFiles, electroMechanicalBomFile,
     * customerElectronicBomFiles }` objects, each list being the `{ documentId,
     * filename, key, location }` reference common.schema.ts defines. jsonb for the
     * reason the section payloads are jsonb. NOT NULL with an empty default, so
     * "no BOM uploaded yet" reads back as `[]` and never as null.
     */
    bomSets: jsonb('bom_sets')
      .notNull()
      .default(sql`'[]'::jsonb`),
    // MANUFACTURING or SOURCING (BOX_BUILD_ENGAGEMENT_MODES). Nullable on purpose: null is
    // "the customer has not been asked", which the client turns into the question, and reads
    // as MANUFACTURING on the server. Text + Zod like `phase`.
    engagementMode: text('engagement_mode'),
    // The sections a SOURCING project buys, in the order the customer opened them. Ignored
    // under MANUFACTURING. Membership in BOXBUILD_SECTIONS is a Zod rule on the way in, for
    // the reason `firmware_board_indexes` has no CHECK either.
    sourcingSections: text('sourcing_sections')
      .array()
      .notNull()
      .default(sql`ARRAY[]::text[]`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.id, t.orgId],
      foreignColumns: [projects.id, projects.orgId],
      name: 'boxbuild_projects_project_fk',
    }).onDelete('cascade'),
    unique('uq_boxbuild_projects_id_org').on(t.id, t.orgId),
    index('idx_boxbuild_projects_org').on(t.orgId),
    index('idx_boxbuild_projects_name_trgm').using(
      'gin',
      sql`${t.projectName} gin_trgm_ops`,
    ),
    index('idx_boxbuild_projects_description_trgm').using(
      'gin',
      sql`${t.description} gin_trgm_ops`,
    ),
  ],
);

/**
 * project_links — "this project is a copy of that one".
 *
 * Elecbits receives a customer's project on an RFQ and, rather than forwarding it, creates its
 * OWN project holding the part it wants to buy out, then sends that to its own vendors. This row
 * is the only thing that remembers the two are related.
 *
 * WHY A COPY AND NOT A SHARE. Everything already built works on the copy with no changes, because
 * to the system it is an ordinary project with Elecbits as the customer — RFQ, quotes, PO/PI,
 * orders, shipping, receiving. Sharing the original instead would mean teaching every screen and
 * every endpoint "who is looking, what do I hide", and one missed rule leaks the customer's data.
 * See notes 37 and 38 for the full argument.
 *
 * NOBODY OUTSIDE ELECBITS SEES THIS. It appears on no customer response and no vendor response.
 * The sub-vendor must never learn the copy came from somewhere, and the end customer must never
 * learn its job was passed on — that is what protects the margin and stops the two dealing around
 * Elecbits.
 *
 * ORIGIN AND COPY, not upstream and downstream. In a supply chain "upstream" means toward the
 * SUPPLIER, so calling the customer's project upstream inverts the industry term inside a
 * procurement product. `origin` / `copy` also matches what the feature is called everywhere else:
 * the button says Create copy, the route ends in `/copy`.
 */
export const projectLinks = pgTable(
  'project_links',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    /** The customer's project, and the customer who owns it. */
    originProjectId: uuid('origin_project_id').notNull(),
    originOrgId: uuid('origin_org_id').notNull(),

    /** The project Elecbits created from it, and Elecbits. */
    copyProjectId: uuid('copy_project_id').notNull(),
    copyOrgId: uuid('copy_org_id').notNull(),

    /** Who pressed the button, on their Elecbits VENDOR membership — the copy is made from the
     *  vendor side, where the RFQ arrives, even though the project it creates is a customer one. */
    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),

    status: projectLinkStatus('status').notNull().default(DEFAULT_PROJECT_LINK_STATUS),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    /*
     * One copy per origin per vendor org.
     *
     * `copy_project_id` is deliberately NOT part of this key. Include it and every row is unique
     * by construction, so the constraint would enforce nothing and a double-clicked button would
     * quietly create two projects and two valid links. Leaving it out is what makes the second
     * press collide, which is what lets the endpoint answer 409 with the copy that already exists.
     */
    unique('uq_project_links_origin_copy_org').on(t.originProjectId, t.copyOrgId),

    /*
     * Both sides composite, against `projects (id, org_id)`.
     *
     * The same trick sourcing_projects and bom_quote_org_selections use: a link cannot name an org that
     * does not own the project beside it. Without these, `origin_org_id` would be a claim rather
     * than a fact — and it is the field that decides whose customer data this is.
     *
     * NOT CASCADING on purpose. A deleted project should not silently erase the record that a
     * copy was made of it; the link is history as much as it is a pointer, and losing it would
     * leave a copy in Elecbits' portal with nothing to say where it came from.
     */
    foreignKey({
      columns: [t.originProjectId, t.originOrgId],
      foreignColumns: [projects.id, projects.orgId],
      name: 'project_links_origin_fk',
    }),
    foreignKey({
      columns: [t.copyProjectId, t.copyOrgId],
      foreignColumns: [projects.id, projects.orgId],
      name: 'project_links_copy_fk',
    }),

    /*
     * NO CONSTRAINT that `copy_org_id` is Elecbits, and it is not an oversight: a Postgres CHECK
     * cannot reference another table, so it cannot ask whether an org is the platform owner. The
     * rule lives in the copy endpoint, which guards on ELECBITS_ORG_SLUG and is the only writer.
     * Move it into the database — as a composite FK against a unique (id, is_platform_owner) —
     * when that column arrives with the platform work (note 38 §5.0).
     */

    /** "Has this vendor already copied this project?" — the read behind the button's state. */
    index('idx_project_links_origin').on(t.originProjectId),
    /** "Which project did this copy come from?" — the trace back, and the guard that stops a copy
     *  being copied again. */
    index('idx_project_links_copy').on(t.copyProjectId),
    /** Every copy this org has made, for the admin list. */
    index('idx_project_links_copy_org').on(t.copyOrgId),
  ],
);

export type ProjectLinkRow = typeof projectLinks.$inferSelect;
