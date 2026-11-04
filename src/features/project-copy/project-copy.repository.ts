import { and, eq } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import type { DocumentKindSnapshot } from '../../db/schema/index.js';
import {
  assemblyProjects,
  bomFiles,
  bomLineItems,
  sourcingProjects,
  documents,
  fabProjects,
  gerberFiles,
  organizations,
  pnpFiles,
  projectLinks,
  projects,
} from '../../db/schema/index.js';
import {
  DEFAULT_ENRICHMENT_STATUS,
  ELECBITS_ORG_SLUG,
  type ProjectType,
} from '../../shared/constants/constants.js';
import { createDocumentsRepository } from '../documents/documents.repository.js';
import { addDistributorRecipients } from '../rfq/rfq.repository.js';

/**
 * Making Elecbits' own copy of a customer's project, and remembering where it came from.
 *
 * Elecbits receives a project on an RFQ and, rather than forwarding it, creates its OWN project
 * holding what it wants to buy out, then sends that to its own vendors. Everything downstream —
 * RFQ, quotes, PO/PI, orders, receiving — then works unchanged, because to the system the copy is
 * an ordinary project with Elecbits as the customer.
 *
 * Split in two on purpose, per project type: a `load*Origin` reads, a `write*Copy` writes, and
 * the service copies the S3 objects in between. The file copy is a network call to another
 * service, and holding a database transaction open across it would put an external timeout in
 * charge of how long we hold a pooled connection.
 */

export interface CopyResult {
  linkId: string;
  /** The distributors the copy was auto-shared with, so they can price it. Empty when none
   *  are connected to this org. */
  distributorIds: string[];
  originProjectId: string;
  copyProjectId: string;
  type: ProjectType;
}

export interface ExistingCopy {
  linkId: string;
  /** Named for which side it is, like `CopyResult` — a bare `projectId` next to a path
   *  parameter of the same name meant two different projects. */
  copyProjectId: string;
}

/** One of the origin's BOM files, with the `documents` half it details. */
export interface OriginFile {
  bomFileId: string;
  filename: string;
  filetype: string;
  filelocation: string;
  filekey: string;
  filesize: number;
  kindSnapshot: DocumentKindSnapshot | null;
  extractedBom: unknown;
  updatedBom: unknown;
  mergedSourceRows: unknown;
}

/** One of the origin's Gerber archives, with the `documents` half it details. */
export interface OriginGerberFile {
  gerberFileId: string;
  filename: string;
  filetype: string;
  filelocation: string;
  filekey: string;
  filesize: number;
  kindSnapshot: DocumentKindSnapshot | null;
  extractedGerber: unknown;
}

/** One of the origin's Pick & Place files, with the `documents` half it details. */
export interface OriginPnpFile {
  pnpFileId: string;
  filename: string;
  filetype: string;
  filelocation: string;
  filekey: string;
  filesize: number;
  kindSnapshot: DocumentKindSnapshot | null;
  extractedPnp: unknown;
  updatedPnp: unknown;
}

/** Any origin file after its object has been duplicated — a new key of Elecbits' own. */
export type Copied<T> = T & { newFilekey: string; newFilelocation: string };

/** The same BOM file after its object has been duplicated. */
export type CopiedFile = Copied<OriginFile>;

/** Everything the copy needs from the origin. Declared rather than inferred: the write takes it
 *  as a parameter, and inferring it from the read would make the two mutually recursive. */
export interface SourcingOrigin {
  project: typeof sourcingProjects.$inferSelect | undefined;
  files: OriginFile[];
  lines: (typeof bomLineItems.$inferSelect)[];
}

/** A fabrication project's origin: its detail row and the Gerbers it was created from. */
export interface FabricationOrigin {
  project: typeof fabProjects.$inferSelect | undefined;
  gerbers: OriginGerberFile[];
}

/** An assembly project's origin: its detail row and all three kinds of file it links. */
export interface AssemblyOrigin {
  project: typeof assemblyProjects.$inferSelect | undefined;
  boms: OriginFile[];
  gerbers: OriginGerberFile[];
  pnps: OriginPnpFile[];
}

/** Who is copying what, into where — the same four facts for every project type. The membership
 *  is null for the automatic copy made at project creation, which no person pressed. */
export interface CopyTarget {
  originProjectId: string;
  originOrgId: string;
  copyOrgId: string;
  createdByMembershipId: string | null;
}

/** The supertype row. Every detail table's composite FK points at (id, org_id) here, so nothing
 *  else in a copy can be written until this exists. */
const insertCopyProject = async (
  tx: DbClient,
  target: CopyTarget,
  type: ProjectType,
): Promise<string> => {
  const [row] = await tx.orm
    .insert(projects)
    .values({
      orgId: target.copyOrgId,
      type,
      createdByMembershipId: target.createdByMembershipId,
    })
    .returning({ id: projects.id });
  return row.id;
};

/**
 * The `documents` half of a copied file. Returns its id, which the typed detail row (BOM, Gerber,
 * Pick & Place) then reuses as its own — the composite FK on (id, org_id) means the document has
 * to exist before the detail row can claim it.
 */
const insertCopiedDocument = async (
  tx: DbClient,
  target: CopyTarget,
  file: Copied<{
    filename: string;
    filetype: string;
    filesize: number;
    kindSnapshot: DocumentKindSnapshot | null;
  }>,
): Promise<string> => {
  const [doc] = await tx.orm
    .insert(documents)
    .values({
      orgId: target.copyOrgId,
      // The copy lives in Elecbits' CUSTOMER portal: it is a project Elecbits owns and buys
      // against, even though the button that made it sits on the vendor side.
      portalType: 'customer',
      // Whoever pressed the button owns this row now (nobody, for the automatic copy). The
      // customer's uploader is not carried across — it is a membership in an org this copy must
      // not name.
      uploadedByMembershipId: target.createdByMembershipId,
      // No `project_id` here on purpose — `documents` has none. A document reaches its project
      // through the typed detail row and its `document_shares` row.
      kindSnapshot: file.kindSnapshot,
      filename: file.filename,
      filetype: file.filetype,
      filelocation: file.newFilelocation,
      filekey: file.newFilekey,
      filesize: file.filesize,
    })
    .returning({ id: documents.id });
  return doc.id;
};

/**
 * Place the copied files on the copy, for Elecbits' own customer face — the same self-share
 * fabrication and assembly creation write. `document_shares` is what a project's file room reads,
 * so without it the copy's Gerbers and BOMs would be missing from its own document list.
 */
const shareCopiedFiles = (
  tx: DbClient,
  target: CopyTarget,
  copyProjectId: string,
  documentIds: string[],
): Promise<number> =>
  createDocumentsRepository(tx).createShares(
    {
      documentIds,
      sharedByOrgId: target.copyOrgId,
      projectId: copyProjectId,
      sharedByMembershipId: target.createdByMembershipId,
      audiences: [{ orgId: target.copyOrgId, portalType: 'customer' }],
    },
    tx,
  );

/** The link row — the only record that the two projects are related. */
const insertLink = async (
  tx: DbClient,
  target: CopyTarget,
  copyProjectId: string,
): Promise<string> => {
  const [link] = await tx.orm
    .insert(projectLinks)
    .values({
      originProjectId: target.originProjectId,
      originOrgId: target.originOrgId,
      copyProjectId,
      copyOrgId: target.copyOrgId,
      createdByMembershipId: target.createdByMembershipId,
    })
    .returning({ id: projectLinks.id });
  return link.id;
};

/** A project's BOM files joined to `documents`, which is where the size and kind live — a BOM
 *  file is the detail half of a document row, sharing its id. */
const selectBomFiles = (db: DbClient, projectId: string, orgId: string) =>
  db.orm
    .select({
      bomFileId: bomFiles.id,
      filename: bomFiles.filename,
      filetype: bomFiles.filetype,
      filelocation: bomFiles.filelocation,
      filekey: bomFiles.filekey,
      filesize: documents.filesize,
      kindSnapshot: documents.kindSnapshot,
      extractedBom: bomFiles.extractedBom,
      updatedBom: bomFiles.updatedBom,
      mergedSourceRows: bomFiles.mergedSourceRows,
    })
    .from(bomFiles)
    .innerJoin(documents, eq(documents.id, bomFiles.id))
    .where(and(eq(bomFiles.projectId, projectId), eq(bomFiles.orgId, orgId)));

const selectGerberFiles = (
  db: DbClient,
  projectId: string,
  orgId: string,
): Promise<OriginGerberFile[]> =>
  db.orm
    .select({
      gerberFileId: gerberFiles.id,
      filename: gerberFiles.filename,
      filetype: gerberFiles.filetype,
      filelocation: gerberFiles.filelocation,
      filekey: gerberFiles.filekey,
      filesize: documents.filesize,
      kindSnapshot: documents.kindSnapshot,
      extractedGerber: gerberFiles.extractedGerber,
    })
    .from(gerberFiles)
    .innerJoin(documents, eq(documents.id, gerberFiles.id))
    .where(and(eq(gerberFiles.projectId, projectId), eq(gerberFiles.orgId, orgId)));

const selectPnpFiles = (
  db: DbClient,
  projectId: string,
  orgId: string,
): Promise<OriginPnpFile[]> =>
  db.orm
    .select({
      pnpFileId: pnpFiles.id,
      filename: pnpFiles.filename,
      filetype: pnpFiles.filetype,
      filelocation: pnpFiles.filelocation,
      filekey: pnpFiles.filekey,
      filesize: documents.filesize,
      kindSnapshot: documents.kindSnapshot,
      extractedPnp: pnpFiles.extractedPnp,
      updatedPnp: pnpFiles.updatedPnp,
    })
    .from(pnpFiles)
    .innerJoin(documents, eq(documents.id, pnpFiles.id))
    .where(and(eq(pnpFiles.projectId, projectId), eq(pnpFiles.orgId, orgId)));

/** Copy BOM files onto a copy project. Returns old bom_file id -> new one, so anything keyed on
 *  the origin's file (component sourcing's lines) can follow it across. */
const insertCopiedBoms = async (
  tx: DbClient,
  target: CopyTarget,
  copyProjectId: string,
  files: CopiedFile[],
): Promise<Map<string, string>> => {
  const idByOrigin = new Map<string, string>();
  for (const file of files) {
    const docId = await insertCopiedDocument(tx, target, file);
    await tx.orm.insert(bomFiles).values({
      id: docId,
      orgId: target.copyOrgId,
      projectId: copyProjectId,
      uploadedByMembershipId: target.createdByMembershipId,
      filename: file.filename,
      filetype: file.filetype,
      filelocation: file.newFilelocation,
      filekey: file.newFilekey,
      // The parsed BOM carries over as data. Re-parsing would be pointless work and would risk a
      // different result from the same bytes.
      extractedBom: file.extractedBom,
      updatedBom: file.updatedBom,
      mergedSourceRows: file.mergedSourceRows,
    });
    idByOrigin.set(file.bomFileId, docId);
  }
  return idByOrigin;
};

/** Copy Gerber archives onto a copy project. Returns the new ids. */
const insertCopiedGerbers = async (
  tx: DbClient,
  target: CopyTarget,
  copyProjectId: string,
  files: Copied<OriginGerberFile>[],
): Promise<string[]> => {
  const ids: string[] = [];
  for (const file of files) {
    const docId = await insertCopiedDocument(tx, target, file);
    await tx.orm.insert(gerberFiles).values({
      id: docId,
      orgId: target.copyOrgId,
      projectId: copyProjectId,
      uploadedByMembershipId: target.createdByMembershipId,
      filename: file.filename,
      filetype: file.filetype,
      filelocation: file.newFilelocation,
      filekey: file.newFilekey,
      // The parser's board spec is a pure function of the bytes, which are identical.
      extractedGerber: file.extractedGerber,
    });
    ids.push(docId);
  }
  return ids;
};

/** Copy Pick & Place files onto a copy project. Returns the new ids. */
const insertCopiedPnps = async (
  tx: DbClient,
  target: CopyTarget,
  copyProjectId: string,
  files: Copied<OriginPnpFile>[],
): Promise<string[]> => {
  const ids: string[] = [];
  for (const file of files) {
    const docId = await insertCopiedDocument(tx, target, file);
    await tx.orm.insert(pnpFiles).values({
      id: docId,
      orgId: target.copyOrgId,
      projectId: copyProjectId,
      uploadedByMembershipId: target.createdByMembershipId,
      filename: file.filename,
      filetype: file.filetype,
      filelocation: file.newFilelocation,
      filekey: file.newFilekey,
      // The customer's placement edits travel with the file: they are part of what the board
      // needs, not a record of who made them.
      extractedPnp: file.extractedPnp,
      updatedPnp: file.updatedPnp,
    });
    ids.push(docId);
  }
  return ids;
};

export const createProjectCopyRepository = (db: DbClient) => ({
  /** Which org owns a project. Used to answer "this is your own project" before the RFQ gate
   *  turns it into a 404 — telling a caller about a project they OWN discloses nothing. */
  findProjectOwner: async (projectId: string): Promise<string | undefined> => {
    const rows = await db.orm
      .select({ orgId: projects.orgId })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    return rows[0]?.orgId;
  },

  /** The platform vendor's org id. Mirrors `fab.quote.repository`'s lookup of the same thing —
   *  the slug is how this codebase already identifies Elecbits. */
  findElecbitsOrgId: async (): Promise<string | undefined> => {
    const rows = await db.orm
      .select({ id: organizations.id })
      .from(organizations)
      .where(eq(organizations.slug, ELECBITS_ORG_SLUG))
      .limit(1);
    return rows[0]?.id;
  },

  /** An org's id by slug — how the vendor elecbits sources through is identified. */
  findOrgIdBySlug: async (slug: string): Promise<string | undefined> => {
    const rows = await db.orm
      .select({ id: organizations.id })
      .from(organizations)
      .where(eq(organizations.slug, slug))
      .limit(1);
    return rows[0]?.id;
  },

  /**
   * The copy this org has already made of this project, if any.
   *
   * Read before writing so a second press can be answered with the project that exists rather
   * than a constraint violation — the unique key would refuse it either way, but a 409 naming the
   * copy is something the UI can act on.
   */
  findExistingCopy: async (
    originProjectId: string,
    copyOrgId: string,
  ): Promise<ExistingCopy | undefined> => {
    const rows = await db.orm
      .select({ linkId: projectLinks.id, copyProjectId: projectLinks.copyProjectId })
      .from(projectLinks)
      .where(
        and(
          eq(projectLinks.originProjectId, originProjectId),
          eq(projectLinks.copyOrgId, copyOrgId),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /**
   * Whether this project is ITSELF a copy.
   *
   * Copies are one level deep (note 37 §9): a vendor may not pass a job on again. Elecbits is the
   * only org that can copy at all, so this guards the one case its own portal could reach —
   * copying a project it already created as a copy.
   */
  isACopy: async (projectId: string): Promise<boolean> => {
    const rows = await db.orm
      .select({ id: projectLinks.id })
      .from(projectLinks)
      .where(eq(projectLinks.copyProjectId, projectId))
      .limit(1);
    return rows.length > 0;
  },

  /** Everything the copy needs from the origin, read before any of it is duplicated. */
  loadSourcingOrigin: async (
    projectId: string,
    orgId: string,
  ): Promise<SourcingOrigin> => {
    const [project] = await db.orm
      .select()
      .from(sourcingProjects)
      .where(and(eq(sourcingProjects.id, projectId), eq(sourcingProjects.orgId, orgId)))
      .limit(1);

    const files = await selectBomFiles(db, projectId, orgId);

    const lines = await db.orm
      .select()
      .from(bomLineItems)
      .where(and(eq(bomLineItems.projectId, projectId), eq(bomLineItems.orgId, orgId)));

    return { project, files, lines };
  },

  /**
   * Write the copy and the link. One transaction.
   *
   * A half-copied project with no link is worse than no copy at all: it would sit in Elecbits'
   * portal with nothing to say what it was for, and the uniqueness rule that makes the button
   * idempotent would not cover it.
   *
   * Not copied at all: offers, selections, quotes, RFQ recipients, the customer's identity. The
   * copy starts as an unquoted project, which is what it is.
   */
  writeSourcingCopy: async (
    input: CopyTarget & {
      origin: SourcingOrigin & { project: typeof sourcingProjects.$inferSelect };
      copiedFiles: CopiedFile[];
    },
  ): Promise<CopyResult> =>
    db.transaction(async (tx) => {
      const { project, lines } = input.origin;

      const copyProjectId = await insertCopyProject(tx, input, 'component_sourcing');

      await tx.orm.insert(sourcingProjects).values({
        id: copyProjectId,
        orgId: input.copyOrgId,
        createdByMembershipId: input.createdByMembershipId,
        name: project.name,
        // Inherited: the COPY is what the enrichment worker drains, so a copy that lost its BOM
        // type would have its mechanical lines sent to DigiKey after all.
        bomType: project.bomType,
        boardsCount: project.boardsCount,
        description: project.description,
        preferredPaymentTerms: project.preferredPaymentTerms,
        certification: project.certification,
        production: project.production,
        alternate: project.alternate,
      });

      // Old bom_file id -> new one, so each copied line attaches to the copy of its own file.
      const fileIdByOrigin = await insertCopiedBoms(
        tx,
        input,
        copyProjectId,
        input.copiedFiles,
      );
      // On the copy's own file list, as fabrication and assembly copies already are: without the
      // self-share the BOM is attached (and quoted) but missing from the project's files.
      await shareCopiedFiles(tx, input, copyProjectId, [...fileIdByOrigin.values()]);

      if (lines.length > 0) {
        await tx.orm.insert(bomLineItems).values(
          lines.map((line) => ({
            bomFileId: fileIdByOrigin.get(line.bomFileId) as string,
            // The thread back to the line this came from. Without it a price quoted here
            // has no way home: the copy's rows are new ids, and matching on MPN and
            // position breaks the moment the copy is edited (note 40).
            originLineId: line.id,
            orgId: input.copyOrgId,
            projectId: copyProjectId,
            componentId: line.componentId,
            rawMpn: line.rawMpn,
            // Carried, not dropped: for a mechanical or other-material line this may be the
            // ONLY thing identifying the item, and the vendor prices the copy, not the origin.
            itemName: line.itemName,
            // The requested unit travels too: the vendor prices the COPY, so a copy that lost
            // the unit would be quoted in whatever the vendor assumed.
            uomId: line.uomId,
            packagingId: line.packagingId,
            manufacturerHint: line.manufacturerHint,
            descriptionHint: line.descriptionHint,
            designatorHint: line.designatorHint,
            // The line's category travels with it (who chose it does not: that is the origin
            // org's member), so the copy's vendor sees the part filed the same way.
            materialCategoryId: line.materialCategoryId,
            /*
             * The buyer's conditions on the part travel too, for the reason the unit does: the
             * vendor prices the COPY. A supplier quoting blind to "this needs a certificate" or
             * "nothing older than twelve months" returns a price against conditions they never
             * saw — and the buyer cannot accept it without re-asking.
             *
             * They are the ORIGIN buyer's requirements, not the copy org's, and they stay that
             * way: the copy is quoted against them, never allowed to edit them back.
             */
            dateCodeMaxAgeMonths: line.dateCodeMaxAgeMonths,
            minShelfLifeRemainingPct: line.minShelfLifeRemainingPct,
            cocRequired: line.cocRequired,
            quantity: line.quantity,
            position: line.position,
            /*
             * ENQUEUED — and this reverses what this file used to say.
             *
             * It used to settle these lines so the worker could never claim them, because
             * distributor offers were credited to the platform vendor unconditionally: a
             * priced copy meant it quoting itself on a project it is the CUSTOMER of.
             *
             * That was an attribution bug, not a pricing one. Offers are now credited to the
             * distributor that actually quoted them, and the copy is exactly where sourcing
             * belongs: DigiKey and Mouser are its vendors, and the price crosses back to the
             * original as the platform vendor's own offer, with margin (note 40).
             *
             * The original's lines are the ones held out of the queue now — see
             * `awaiting_quote`. Exactly one side of a copied pair may be claimable, or every
             * line is fetched and paid for twice.
             */
            /*
             * ...unless there is nothing to enqueue it FOR. A mechanical or other-material BOM has
             * no catalogue to look up, so its lines are settled `no_source` at write time and the
             * worker never sees them. This is the side that matters: the copy is what the worker
             * drains, so gating only the origin would change nothing.
             */
            enrichmentStatus:
              project.bomType === 'electrical' ? DEFAULT_ENRICHMENT_STATUS : 'no_source',
            // A fresh line, not a resumed one: the origin's attempt count and error belong to
            // the origin's own enrichment run.
            attempts: 0,
          })),
        );
      }

      const linkId = await insertLink(tx, input, copyProjectId);

      /*
       * Share the copy with the distributors in the SAME transaction that creates it, so a
       * copy never exists without the recipients that are supposed to price it.
       *
       * ONLY for an ELECTRICAL BOM. DigiKey and Mouser are component distributors: they cannot
       * price a machined bracket or a tube of adhesive, so putting a mechanical or consumables
       * copy in their inbox asks two outside companies for a quote nobody expects them to give.
       *
       * This mirrors the enrichment gate rather than duplicating a rule: a material BOM's lines
       * are already settled `no_source` at write time (just above), so the worker never asks the
       * distributor APIs about them. Until now the RFQ recipients were added anyway — the costly
       * half was gated and the visible half was not.
       *
       * `addDistributorRecipients` does not stamp `projects.shared_at`, which is the point:
       * the copy has to stay editable afterwards (note 40). Rows only, no S3 and no external
       * call, so it is safe inside the transaction — unlike the file copies, which the
       * service does before opening it.
       *
       * Fabrication and assembly share through `rfq.sendRfq` in the service instead, which
       * DOES stamp. See the note beside `autoCopyForPlatformVendor` there.
       */
      const distributorIds =
        project.bomType === 'electrical'
          ? await addDistributorRecipients(
              tx,
              copyProjectId,
              input.copyOrgId,
              input.createdByMembershipId,
            )
          : [];

      return {
        linkId,
        originProjectId: input.originProjectId,
        copyProjectId,
        type: 'component_sourcing',
        distributorIds,
      };
    }),

  /** A fabrication project's detail row and Gerbers, read before any of it is duplicated. */
  loadFabricationOrigin: async (
    projectId: string,
    orgId: string,
  ): Promise<FabricationOrigin> => {
    const [project] = await db.orm
      .select()
      .from(fabProjects)
      .where(and(eq(fabProjects.id, projectId), eq(fabProjects.orgId, orgId)))
      .limit(1);
    const gerbers = await selectGerberFiles(db, projectId, orgId);
    return { project, gerbers };
  },

  /**
   * Write a fabrication copy and its link. One transaction, for the reason the component-sourcing
   * write gives.
   *
   * Not copied: the fab quote sheet, its API offers and org selections, RFQ recipients. The copy
   * starts with no price. On it Elecbits is the customer, so any API price it later gets is
   * attributed to the vendor it was sent to (JLCPCB, for the automatic copy), never to Elecbits.
   */
  writeFabricationCopy: async (
    input: CopyTarget & {
      origin: FabricationOrigin & { project: typeof fabProjects.$inferSelect };
      copiedGerbers: Copied<OriginGerberFile>[];
    },
  ): Promise<CopyResult> =>
    db.transaction(async (tx) => {
      const { project } = input.origin;

      const copyProjectId = await insertCopyProject(tx, input, 'pcb_fabrication');

      // Listed field by field rather than spread, so a column added to fab_projects later has
      // to be consciously carried across rather than leaking into copies by default.
      await tx.orm.insert(fabProjects).values({
        id: copyProjectId,
        orgId: input.copyOrgId,
        createdByMembershipId: input.createdByMembershipId,
        name: project.name,
        description: project.description,
        baseMaterial: project.baseMaterial,
        pcbQuantity: project.pcbQuantity,
        buildType: project.buildType,
        orderPreferences: project.orderPreferences,
        pcbSpecification: project.pcbSpecification,
        testingQualityAndIdentification: project.testingQualityAndIdentification,
        electricalAndSurface: project.electricalAndSurface,
        edgeAndMechanical: project.edgeAndMechanical,
        viasAndDrill: project.viasAndDrill,
        packagingAndHandling: project.packagingAndHandling,
      });

      const gerberIds = await insertCopiedGerbers(
        tx,
        input,
        copyProjectId,
        input.copiedGerbers,
      );
      await shareCopiedFiles(tx, input, copyProjectId, gerberIds);

      const linkId = await insertLink(tx, input, copyProjectId);
      return {
        linkId,
        originProjectId: input.originProjectId,
        copyProjectId,
        type: 'pcb_fabrication',
        // Shared with its sourcing vendor by the service, not here — see the note there.
        distributorIds: [],
      };
    }),

  /** An assembly project's detail row and its BOM, Gerber and Pick & Place files. */
  loadAssemblyOrigin: async (
    projectId: string,
    orgId: string,
  ): Promise<AssemblyOrigin> => {
    const [project] = await db.orm
      .select()
      .from(assemblyProjects)
      .where(and(eq(assemblyProjects.id, projectId), eq(assemblyProjects.orgId, orgId)))
      .limit(1);
    const [boms, gerbers, pnps] = await Promise.all([
      selectBomFiles(db, projectId, orgId),
      selectGerberFiles(db, projectId, orgId),
      selectPnpFiles(db, projectId, orgId),
    ]);
    return { project, boms, gerbers, pnps };
  },

  /**
   * Write an assembly copy and its link. One transaction.
   *
   * No BOM line items are written: assembly creation materializes none (the BOM is linked as a
   * record of what is on the board), so the copy carries the files and nothing more. Quotes,
   * selections and RFQ recipients are not copied, as for every other type.
   */
  writeAssemblyCopy: async (
    input: CopyTarget & {
      origin: AssemblyOrigin & { project: typeof assemblyProjects.$inferSelect };
      copiedBoms: CopiedFile[];
      copiedGerbers: Copied<OriginGerberFile>[];
      copiedPnps: Copied<OriginPnpFile>[];
    },
  ): Promise<CopyResult> =>
    db.transaction(async (tx) => {
      const { project } = input.origin;

      const copyProjectId = await insertCopyProject(tx, input, 'pcb_assembly');

      // Field by field for the same reason as the fabrication copy.
      await tx.orm.insert(assemblyProjects).values({
        id: copyProjectId,
        orgId: input.copyOrgId,
        createdByMembershipId: input.createdByMembershipId,
        name: project.name,
        description: project.description,
        buildType: project.buildType,
        assembledPcbDeliveryLeadTime: project.assembledPcbDeliveryLeadTime,
        componentAndBomDetails: project.componentAndBomDetails,
        assemblyConfiguration: project.assemblyConfiguration,
        testingQualityAndInspection: project.testingQualityAndInspection,
        packagingAndLogistics: project.packagingAndLogistics,
      });

      const bomIds = await insertCopiedBoms(tx, input, copyProjectId, input.copiedBoms);
      const gerberIds = await insertCopiedGerbers(
        tx,
        input,
        copyProjectId,
        input.copiedGerbers,
      );
      const pnpIds = await insertCopiedPnps(tx, input, copyProjectId, input.copiedPnps);
      await shareCopiedFiles(tx, input, copyProjectId, [
        ...bomIds.values(),
        ...gerberIds,
        ...pnpIds,
      ]);

      const linkId = await insertLink(tx, input, copyProjectId);
      return {
        linkId,
        originProjectId: input.originProjectId,
        copyProjectId,
        type: 'pcb_assembly',
        // Shared with its sourcing vendor by the service, not here — see the note there.
        distributorIds: [],
      };
    }),
});

export type ProjectCopyRepository = ReturnType<typeof createProjectCopyRepository>;
