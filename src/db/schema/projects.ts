import { sql } from "drizzle-orm";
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
} from "drizzle-orm/pg-core";
import { DEFAULT_PAYMENT_TERM } from "../../shared/constants/constants.js";
import { memberships, organizations } from "./identity.js";
import { projectType } from "./enums.js";

/**
 * Shared project identity: org, kind, creator, and timestamps.
 * Kind-specific data stays in detail tables; shared records reference this table.
 */
export const projects = pgTable(
  "projects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    type: projectType("type").notNull(),
    createdByMembershipId: uuid("created_by_membership_id").references(
      () => memberships.id,
      { onDelete: "set null" },
    ),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("idx_projects_org").on(t.orgId),
    // Counting or scoping an org's projects by kind is the only access path that
    // doesn't already start from a known id, so org+type is the pair worth indexing.
    index("idx_projects_org_type").on(t.orgId, t.type),
    // Redundant as a key — `id` is already unique on its own — and that is exactly
    // the point: a detail table that keeps its own copy of org_id points a COMPOSITE
    // FK at this pair, so Postgres rejects any detail row claiming an owner its
    // parent doesn't have. Without this there is nothing for such an FK to reference.
    unique("uq_projects_id_org").on(t.id, t.orgId),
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
  "cs_projects",
  {
    // PK = FK: supplied by the caller from the parent `projects` row it details.
    // The FK itself is declared composite in the table config below.
    id: uuid("id").primaryKey(),
    // Denormalized from the parent so every tenant-scoped read stays single-table;
    // the composite FK below is what keeps the copy honest.
    orgId: uuid("org_id").notNull(),
    createdByMembershipId: uuid("created_by_membership_id").references(
      () => memberships.id,
      { onDelete: "set null" },
    ),
    name: text("name").notNull(),
    boardsCount: integer("boards_count").notNull(),
    description: text("description"),
    preferredPaymentTerms: smallint("preferred_payment_terms")
      .notNull()
      .default(DEFAULT_PAYMENT_TERM),
    certification: jsonb("certification").notNull(), // { required, type? }
    production: jsonb("production").notNull(), // { stage, ... }
    alternate: jsonb("alternate").notNull(), // { acceptable, suggestion? }
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    // The link to the supertype. Composite on purpose: matching (id, org_id)
    // against the parent's unique (id, org_id) is what makes the denormalized
    // org_id unfalsifiable rather than merely conventional. Cascades, so a deleted
    // project takes its component-sourcing detail with it.
    foreignKey({
      columns: [t.id, t.orgId],
      foreignColumns: [projects.id, projects.orgId],
      name: "cs_projects_project_fk",
    }).onDelete("cascade"),
    index("idx_cs_projects_org").on(t.orgId),
    // Trigram GIN indexes for the projects-list substring search (name ILIKE
    // '%q%' OR description ILIKE '%q%'). A leading wildcard can't use a btree, so
    // trigram is what makes the search index-backed. Separate per column so the OR
    // can BitmapOr the two. Requires the pg_trgm extension (enabled in 0023).
    index("idx_cs_projects_name_trgm").using(
      "gin",
      sql`${t.name} gin_trgm_ops`,
    ),
    index("idx_cs_projects_description_trgm").using(
      "gin",
      sql`${t.description} gin_trgm_ops`,
    ),
  ],
);

export const assemblyProjects = pgTable(
  "assembly_projects",
  {
    // PK = FK. See the note above: one id for the project, whatever kind it is.
    // The FK itself is declared composite in the table config below.
    // Note todo (at the time of project creation) : here id is not random, it will be coming from parent projects table
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id").notNull(),
    createdByMembershipId: uuid("created_by_membership_id").references(
      () => memberships.id,
      { onDelete: "set null" },
    ),

    name: text("name").notNull(),
    description: text("description"),
    // Board quantity is NOT a column here (unlike cs_projects): the form groups it
    // under Assembly Configuration, so it lives in that jsonb group. If assembly
    // BOM quoting ever lands, CLAIM_SQL has to read it as
    // (assembly_configuration->>'boardsCount')::int rather than a plain column.
    buildType: text("build_type"),
    // TODO: put boards count outside the json
    assembledPcbDeliveryLeadTime: text("assembled_pcb_delivery_lead_time"),

    // --- Zod-validated jsonb groups, one per remaining wizard section ---------
    componentAndBomDetails: jsonb("component_and_bom_details").notNull(),
    assemblyConfiguration: jsonb("assembly_configuration").notNull(),
    testingQualityAndInspection: jsonb(
      "testing_quality_and_inspection",
    ).notNull(),
    packagingAndLogistics: jsonb("packaging_and_logistics").notNull(),

    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    // The link to the supertype. Composite on purpose: matching (id, org_id) against
    // the parent's unique (id, org_id) is what makes the denormalized org_id
    // unfalsifiable rather than merely conventional. Cascades, so a deleted project
    // takes its assembly detail with it.
    foreignKey({
      columns: [t.id, t.orgId],
      foreignColumns: [projects.id, projects.orgId],
      name: "assembly_projects_project_fk",
    }).onDelete("cascade"),
    index("idx_assembly_projects_org").on(t.orgId),
    // Redundant as a key (id is already unique on its own) — and that's the point: an
    // assembly-specific detail table (e.g. assembly_quotes) points a COMPOSITE FK at this
    // pair so its denormalized org_id can't claim an owner the project doesn't have, AND the
    // quote can't attach to a non-assembly project. Mirrors uq_projects_id_org.
    unique("uq_assembly_projects_id_org").on(t.id, t.orgId),

    index("idx_assembly_projects_name_trgm").using(
      "gin",
      sql`${t.name} gin_trgm_ops`,
    ),
    index("idx_assembly_projects_description_trgm").using(
      "gin",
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
  "fab_projects",
  {
    // PK = FK. See the note on cs_projects: one id per project, whatever kind it is.
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id").notNull(),
    createdByMembershipId: uuid("created_by_membership_id").references(
      () => memberships.id,
      { onDelete: "set null" },
    ),

    name: text("name").notNull(),
    description: text("description"),

    // The discriminant for every jsonb group below, and the one project-level fact a
    // dashboard filters on — so a column. TEXT + Zod rather than a pg enum, so adding a
    // seventh substrate is a data change, not a migration.
    baseMaterial: text("base_material").notNull(),
    // How many boards. A column for the same reasons as cs_projects.boards_count: it is
    // universal across materials, it is a list field, and quoting multiplies by it.
    pcbQuantity: integer("pcb_quantity").notNull(),
    // prototype | pilot | production. Same column shape as assembly_projects — but the
    // value set IS agreed here, so Zod enforces an enum rather than free text.
    buildType: text("build_type"),

    orderPreferences: jsonb("order_preferences").notNull(),

    // --- Zod-validated jsonb groups, one per form section --------------------
    pcbSpecification: jsonb("pcb_specification").notNull(),

    testingQualityAndIdentification: jsonb(
      "testing_quality_and_identification",
    ).notNull(),

    electricalAndSurface: jsonb("electrical_and_surface").notNull(),

    // Nullable — see the header. Absent, not empty, for the materials that lack them.
    edgeAndMechanical: jsonb("edge_and_mechanical"),

    viasAndDrill: jsonb("vias_and_drill"),

    packagingAndHandling: jsonb("packaging_and_handling").notNull(),

    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    // Composite on purpose — the same unfalsifiable-org_id trick as the tables above.
    foreignKey({
      columns: [t.id, t.orgId],
      foreignColumns: [projects.id, projects.orgId],
      name: "fab_projects_project_fk",
    }).onDelete("cascade"),
    // Redundant as a key — `id` is unique on its own — and that is the point: the quote
    // tables keep their own copy of org_id and point a COMPOSITE FK at this pair, so a quote
    // can neither claim an owner the project doesn't have nor attach to a project of another
    // kind. Mirrors uq_assembly_projects_id_org.
    unique("uq_fab_projects_id_org").on(t.id, t.orgId),
    index("idx_fab_projects_org").on(t.orgId),
    // The dashboard's "FR-4 boards in this org" filter; also serves plain org lookups.
    index("idx_fab_projects_org_material").on(t.orgId, t.baseMaterial),
    index("idx_fab_projects_name_trgm").using(
      "gin",
      sql`${t.name} gin_trgm_ops`,
    ),
    index("idx_fab_projects_description_trgm").using(
      "gin",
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
  "boxbuild_projects",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id").notNull(),
    createdByMembershipId: uuid("created_by_membership_id").references(
      () => memberships.id,
      { onDelete: "set null" },
    ),
    projectName: text("project_name").notNull(),
    description: text("description"),
    industry: text("industry").notNull(),
    boardsCount: integer("boards_count").notNull(),
    totalUnits: integer("total_units").notNull(),
    production: jsonb("production").notNull(),
    // No column default on purpose: the value is defaulted at the Zod boundary
    // (boxbuild.schema.ts) from BOX_BUILD_PAYMENT_TERMS, whose 25% term is not in
    // PAYMENT_TERMS. A column default here would be a second source of truth that
    // silently drifts from it — as it already did, sitting at 30 in an existing
    // database while the schema said 100. NOT NULL still holds; every write supplies it.
    preferredPaymentTerms: smallint("preferred_payment_terms").notNull(),
    estimatedTimeline: text("estimated_timeline"),
    referenceLinks: text("reference_links"),
    contactPerson: text("contact_person"),
    phone: text("phone"),
    email: text("email"),
    ndaRequired: jsonb("nda_required").notNull().default(false),
    // Where the project sits in the requirement gathering flow. Only two states today
    // (see BOX_BUILD_PHASES); text + Zod so a third costs no migration.
    phase: text("phase").notNull().default("PROJECT_CREATED"),
    requirementsSubmittedAt: timestamp("requirements_submitted_at", {
      withTimezone: true,
    }),
    // The boards the customer opted into firmware for. A small ordered set of ints owned
    // entirely by this row, with no attributes of its own, so a join table would be pure
    // ceremony — the same trade chat_messages.attachment_document_ids makes.
    //
    // NOT NULL with an empty default: `[]` means "no board needs firmware", which is a real
    // and valid answer for a product of passive boards. It differs from "not yet decided"
    // only in ways `phase` already tells the UI, so a nullable column would buy a third
    // state nobody can act on. Membership in 1..boards_count is a service rule — no CHECK
    // can compare an array element against another column of the same row.
    firmwareBoardIndexes: integer("firmware_board_indexes")
      .array()
      .notNull()
      .default(sql`ARRAY[]::integer[]`),
    /**
     * The product's bills of materials, held here rather than inside each board's
     * `componentProcurement` section.
     *
     * One BOM covers the whole product, not one board: the customer uploads a single
     * electronics BOM and a single electro-mechanical BOM however many PCBs the box
     * contains. Keeping a copy in every per-board section row would make `boardsCount`
     * copies of one document and leave nothing to say which is authoritative when they
     * disagree. Everything else that stage collects — grade, priority, safety stock,
     * the alternates policy — genuinely does differ per board and stays there.
     *
     * `customer_electronic_bom_files` is the half of the electronics BOM the customer
     * supplies under HYBRID sourcing. It travels with `electronic_bom_files` because the
     * two are halves of the SAME document; splitting them across scopes would leave one
     * half product-wide and the other per board.
     *
     * Arrays of the `{ documentId, filename, key, location }` reference that
     * common.schema.ts defines, as jsonb for the reason the section payloads are jsonb:
     * a dropzone's contents are a list of references, not columns. NOT NULL with an
     * empty default, so "no BOM uploaded yet" reads back as `[]` and never as null.
     */
    electronicBomFiles: jsonb("electronic_bom_files")
      .notNull()
      .default(sql`'[]'::jsonb`),
    electroMechanicalBomFile: jsonb("electro_mechanical_bom_file")
      .notNull()
      .default(sql`'[]'::jsonb`),
    customerElectronicBomFiles: jsonb("customer_electronic_bom_files")
      .notNull()
      .default(sql`'[]'::jsonb`),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.id, t.orgId],
      foreignColumns: [projects.id, projects.orgId],
      name: "boxbuild_projects_project_fk",
    }).onDelete("cascade"),
    unique("uq_boxbuild_projects_id_org").on(t.id, t.orgId),
    index("idx_boxbuild_projects_org").on(t.orgId),
    index("idx_boxbuild_projects_name_trgm").using(
      "gin",
      sql`${t.projectName} gin_trgm_ops`,
    ),
    index("idx_boxbuild_projects_description_trgm").using(
      "gin",
      sql`${t.description} gin_trgm_ops`,
    ),
  ],
);
