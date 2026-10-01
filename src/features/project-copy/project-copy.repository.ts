import { and, eq } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  bomFiles,
  bomLineItems,
  csProjects,
  documents,
  organizations,
  projectLinks,
  projects,
} from '../../db/schema/index.js';
import {
  DEFAULT_ENRICHMENT_STATUS,
  ELECBITS_ORG_SLUG,
  type ProjectType,
} from '../../shared/constants/constants.js';
import { addDistributorRecipients } from '../rfq/rfq.repository.js';

/**
 * Making Elecbits' own copy of a customer's project, and remembering where it came from.
 *
 * Elecbits receives a project on an RFQ and, rather than forwarding it, creates its OWN project
 * holding what it wants to buy out, then sends that to its own vendors. Everything downstream —
 * RFQ, quotes, PO/PI, orders, receiving — then works unchanged, because to the system the copy is
 * an ordinary project with Elecbits as the customer.
 *
 * Split in two on purpose: `loadComponentSourcingOrigin` reads, `writeComponentSourcingCopy`
 * writes, and the service copies the S3 objects in between. The file copy is a network call to
 * another service, and holding a database transaction open across it would put an external
 * timeout in charge of how long we hold a pooled connection.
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
  kind: string | null;
  extractedBom: unknown;
  updatedBom: unknown;
  mergedSourceRows: unknown;
}

/** The same file after its object has been duplicated — a new key of Elecbits' own. */
export interface CopiedFile extends OriginFile {
  newFilekey: string;
  newFilelocation: string;
}

/** Everything the copy needs from the origin. Declared rather than inferred: the write takes it
 *  as a parameter, and inferring it from the read would make the two mutually recursive. */
export interface ComponentSourcingOrigin {
  project: typeof csProjects.$inferSelect | undefined;
  files: OriginFile[];
  lines: (typeof bomLineItems.$inferSelect)[];
}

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
  loadComponentSourcingOrigin: async (
    projectId: string,
    orgId: string,
  ): Promise<ComponentSourcingOrigin> => {
    const [project] = await db.orm
      .select()
      .from(csProjects)
      .where(and(eq(csProjects.id, projectId), eq(csProjects.orgId, orgId)))
      .limit(1);

    // Joined to `documents` because that is where the file's size and kind live — a BOM file is
    // the detail half of a document row, sharing its id.
    const files = await db.orm
      .select({
        bomFileId: bomFiles.id,
        filename: bomFiles.filename,
        filetype: bomFiles.filetype,
        filelocation: bomFiles.filelocation,
        filekey: bomFiles.filekey,
        filesize: documents.filesize,
        kind: documents.kind,
        extractedBom: bomFiles.extractedBom,
        updatedBom: bomFiles.updatedBom,
        mergedSourceRows: bomFiles.mergedSourceRows,
      })
      .from(bomFiles)
      .innerJoin(documents, eq(documents.id, bomFiles.id))
      .where(and(eq(bomFiles.projectId, projectId), eq(bomFiles.orgId, orgId)));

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
  writeComponentSourcingCopy: async (input: {
    origin: ComponentSourcingOrigin & { project: typeof csProjects.$inferSelect };
    copiedFiles: CopiedFile[];
    originProjectId: string;
    originOrgId: string;
    copyOrgId: string;
    /** NULL when nobody pressed anything — the copy was made automatically as the project
     *  was shared (note 40). Every column it reaches is nullable for that reason. */
    createdByMembershipId: string | null;
  }): Promise<CopyResult> =>
    db.transaction(async (tx) => {
      const { project, lines } = input.origin;

      // The supertype row first: every detail table's composite FK points at (id, org_id) here,
      // so nothing else can be written until this exists.
      const [copyProject] = await tx.orm
        .insert(projects)
        .values({
          orgId: input.copyOrgId,
          type: 'component_sourcing',
          createdByMembershipId: input.createdByMembershipId,
        })
        .returning({ id: projects.id });

      await tx.orm.insert(csProjects).values({
        id: copyProject.id,
        orgId: input.copyOrgId,
        createdByMembershipId: input.createdByMembershipId,
        name: project.name,
        boardsCount: project.boardsCount,
        description: project.description,
        preferredPaymentTerms: project.preferredPaymentTerms,
        certification: project.certification,
        production: project.production,
        alternate: project.alternate,
      });

      // Old bom_file id -> new one, so each copied line attaches to the copy of its own file.
      const fileIdByOrigin = new Map<string, string>();

      for (const file of input.copiedFiles) {
        // The document first — `bom_files.id` IS a document id, and the composite FK on
        // (id, org_id) means the pair has to exist before the detail row can claim it.
        const [doc] = await tx.orm
          .insert(documents)
          .values({
            orgId: input.copyOrgId,
            // The copy lives in Elecbits' CUSTOMER portal: it is a project Elecbits owns and
            // buys against, even though the button that made it sits on the vendor side.
            portalType: 'customer',
            // Whoever pressed the button owns this row now. The customer's uploader is not
            // carried across — it is a membership in an org this copy must not name.
            uploadedByMembershipId: input.createdByMembershipId,
            // No `project_id` here on purpose — `documents` has none. A document reaches its
            // project through the typed detail row (`bom_files.project_id`, written below).
            kind: file.kind ?? undefined,
            filename: file.filename,
            filetype: file.filetype,
            filelocation: file.newFilelocation,
            filekey: file.newFilekey,
            filesize: file.filesize,
          })
          .returning({ id: documents.id });

        await tx.orm.insert(bomFiles).values({
          id: doc.id,
          orgId: input.copyOrgId,
          projectId: copyProject.id,
          uploadedByMembershipId: input.createdByMembershipId,
          filename: file.filename,
          filetype: file.filetype,
          filelocation: file.newFilelocation,
          filekey: file.newFilekey,
          // The parsed BOM carries over as data. Re-parsing would be pointless work and would
          // risk a different result from the same bytes.
          extractedBom: file.extractedBom,
          updatedBom: file.updatedBom,
          mergedSourceRows: file.mergedSourceRows,
        });

        fileIdByOrigin.set(file.bomFileId, doc.id);
      }

      if (lines.length > 0) {
        await tx.orm.insert(bomLineItems).values(
          lines.map((line) => ({
            bomFileId: fileIdByOrigin.get(line.bomFileId) as string,
            // The thread back to the line this came from. Without it a price quoted here
            // has no way home: the copy's rows are new ids, and matching on MPN and
            // position breaks the moment the copy is edited (note 40).
            originLineId: line.id,
            orgId: input.copyOrgId,
            projectId: copyProject.id,
            componentId: line.componentId,
            rawMpn: line.rawMpn,
            manufacturerHint: line.manufacturerHint,
            descriptionHint: line.descriptionHint,
            designatorHint: line.designatorHint,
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
            enrichmentStatus: DEFAULT_ENRICHMENT_STATUS,
            // A fresh line, not a resumed one: the origin's attempt count and error belong to
            // the origin's own enrichment run.
            attempts: 0,
          })),
        );
      }

      const [link] = await tx.orm
        .insert(projectLinks)
        .values({
          originProjectId: input.originProjectId,
          originOrgId: input.originOrgId,
          copyProjectId: copyProject.id,
          copyOrgId: input.copyOrgId,
          createdByMembershipId: input.createdByMembershipId,
        })
        .returning({ id: projectLinks.id });

      /*
       * Share the copy with the distributors in the SAME transaction that creates it, so a
       * copy never exists without the recipients that are supposed to price it.
       *
       * `addDistributorRecipients` does not stamp `projects.shared_at`, which is the point:
       * the copy has to stay editable after this (note 40). Rows only, no S3 and no external
       * call, so it is safe inside the transaction — unlike the file copies, which the
       * service does before opening it.
       */
      const distributorIds = await addDistributorRecipients(
        tx,
        copyProject.id,
        input.copyOrgId,
        input.createdByMembershipId,
      );

      return {
        linkId: link.id,
        originProjectId: input.originProjectId,
        copyProjectId: copyProject.id,
        type: 'component_sourcing',
        distributorIds,
      };
    }),
});

export type ProjectCopyRepository = ReturnType<typeof createProjectCopyRepository>;
