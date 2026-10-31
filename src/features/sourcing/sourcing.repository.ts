import { and, asc, eq, inArray, isNull, ne, notInArray } from 'drizzle-orm';
import createError from 'http-errors';
import type { DbClient } from '../../db/client.js';
import {
  bomFiles,
  bomLineItems,
  documents,
  materialCategories,
  poPiAgreements,
  sourcingProjects,
  organizations,
  projects,
  rfqRecipients,
} from '../../db/schema/index.js';
import {
  AWAITING_QUOTE_STATUS,
  DEFAULT_BOM_TYPE,
  type BomType,
  DEFAULT_ENRICHMENT_STATUS,
  DISTRIBUTOR_ORG_SLUGS,
  ELECBITS_ORG_SLUG,
} from '../../shared/constants/constants.js';
import type { BomRow } from '../bom/bom.schema.js';
import { defaultLineCategoryCode } from './sourcing.line-defaults.js';
import { createDocumentsRepository } from '../documents/documents.repository.js';
import {
  addDistributorRecipients,
  addElecbitsRecipient,
  elecbitsIsRecipientOf,
} from '../rfq/rfq.repository.js';
import { createProjectPartiesRepository } from '../projects/project-parties.repository.js';

/** Component-sourcing data access — the only place this feature touches the DB. */
export type ProjectRow = typeof sourcingProjects.$inferSelect;

/** What a caller supplies to create a project: everything but the identity, which
 *  is minted by the `projects` supertype and copied down (see createWithBoms). */
export type NewProject = Omit<typeof sourcingProjects.$inferInsert, 'id'>;

/** A row of `bom_files.updated_bom` — the frontend-normalized BOM (validated by
 *  updateBomSchema): fixed keys regardless of the original file's column labels. */
type UpdatedBomRow = BomRow;

/**
 * Is this parsed BOM row worth creating a line for?
 *
 * What identifies a line depends on the kind of BOM, and the split is NOT electrical-vs-the-rest:
 *
 *   - `electrical` and `mechanical` both require the PART NUMBER. An electronic part is looked up
 *     at the distributors by MPN, and a mechanical part is ordered against a supplier's material
 *     number (`R983061596`, `DIN933-M6x20-A2`) — both sides have one and quoting without it is
 *     guesswork.
 *   - `other` requires the ITEM NAME instead. "Isopropyl alcohol 99%, 5 L" has no part number by
 *     nature, and its name is the whole of its identity.
 *
 * A row failing this is skipped rather than rejected, because a BOM is parsed from a spreadsheet
 * and a trailing blank row is ordinary. The same rules are checked on the way IN (updateBomSchema,
 * when the client declares the kind) so a row that a human meant to fill gets named there.
 */
const isQuotableRow = (row: {
  rawMpn: string;
  itemName: string;
  quantity: number;
  bomType: BomType;
}): boolean => {
  if (!Number.isFinite(row.quantity) || row.quantity <= 0) return false;
  return row.bomType === 'other' ? row.itemName !== '' : row.rawMpn !== '';
};

/**
 * Every parsed BOM row across a set of files, as `bom_line_items` inserts.
 *
 * ONE mapping, so the shape of a BOM line is stated once.
 *
 * It was extracted when two paths held an identical copy each — creating a project with BOMs
 * attached, and attaching one to a project that already existed. Identical copies are the
 * dangerous kind: adding a column to `bom_line_items` and updating one of them produces no type
 * error and no failing test, just lines that silently lack whatever the buyer typed, on
 * whichever path was not edited.
 *
 * The PATCH that attached BOMs to an existing project has since been reduced to a name and
 * description edit, and the second writer it guards against is now the BOM edit (`replaceBom`),
 * which rebuilds a project's lines from its edited files. Both build through here, so an edited
 * BOM carries every field a created one does.
 *
 * The other writer, `project-copy.repository.ts`, is deliberately NOT folded in — it maps
 * row-to-row rather than parse-to-row, and which fields travel to a copy is a decision per
 * field rather than a mapping to share.
 *
 * `position` is the row's index in its own file, so the quotations screen renders in BOM order
 * — batch-inserted rows share `created_at` and cannot be sorted by it.
 */
const bomLineRowsFrom = (
  boms: readonly { id: string; updatedBom: unknown }[],
  ctx: {
    orgId: string;
    projectId: string;
    bomType: BomType;
    enrichmentStatus: (typeof bomLineItems.$inferInsert)['enrichmentStatus'];
  },
): (typeof bomLineItems.$inferInsert)[] => {
  const rows: (typeof bomLineItems.$inferInsert)[] = [];

  for (const bom of boms) {
    const parsed = (bom.updatedBom ?? []) as UpdatedBomRow[];
    parsed.forEach((row, position) => {
      const rawMpn = row.mpn?.trim() ?? '';
      const itemName = row.itemName?.trim() ?? '';
      const quantity = Math.round(row.quantity);
      if (!isQuotableRow({ rawMpn, itemName, quantity, bomType: ctx.bomType })) return;

      rows.push({
        bomFileId: bom.id,
        orgId: ctx.orgId,
        projectId: ctx.projectId,
        position,
        rawMpn: rawMpn || undefined,
        quantity,
        itemName: itemName || undefined,
        uomId: row.uomId,
        packagingId: row.packagingId,
        manufacturerHint: row.manufacturer?.trim() || undefined,
        descriptionHint: row.description?.trim() || undefined,
        designatorHint: row.designator?.trim() || undefined,
        // What the buyer requires of this part. Undefined where they stated no condition; the
        // column is nullable for the two numbers, so absent stays absent rather than becoming a
        // limit of zero. `cocRequired` is NOT NULL with a default, so it is resolved here.
        dateCodeMaxAgeMonths: row.dateCodeMaxAgeMonths,
        minShelfLifeRemainingPct: row.minShelfLifeRemainingPct,
        cocRequired: row.cocRequired ?? false,
        enrichmentStatus: ctx.enrichmentStatus,
      });
    });
  }

  return rows;
};

// One BOM file on a project, as the project response lists it.
export type ProjectBomFile = { id: string; filename: string; filesize: number };
/**
 * The lines of a mechanical or other-material BOM, each given the category it starts under
 * (`defaultLineCategoryCode`): such a line has no catalogue part to be filed by, so without one it
 * would reach the store as an unplaced component. Shared categories only, the ones every org has.
 * Electrical lines are returned as they are; their category comes from the part.
 */
const withDefaultCategories = async (
  tx: DbClient,
  bomType: BomType,
  lines: (typeof bomLineItems.$inferInsert)[],
): Promise<(typeof bomLineItems.$inferInsert)[]> => {
  if (bomType === 'electrical') return lines;
  const codes = lines.map((line) =>
    defaultLineCategoryCode(bomType, line.itemName, line.descriptionHint),
  );
  const wanted = [...new Set(codes.filter((code): code is string => code !== null))];
  if (wanted.length === 0) return lines;
  const rows = await tx.orm
    .select({ id: materialCategories.id, code: materialCategories.code })
    .from(materialCategories)
    .where(
      and(
        isNull(materialCategories.orgId),
        inArray(materialCategories.code, wanted),
        eq(materialCategories.status, 'active'),
      ),
    );
  const idByCode = new Map(rows.map((row) => [row.code, row.id]));
  return lines.map((line, index) => {
    const code = codes[index];
    return code && idByCode.has(code)
      ? { ...line, materialCategoryId: idByCode.get(code) }
      : line;
  });
};

// Insert built lines, each non-electrical one under its default category.
const insertLineRows = async (
  tx: DbClient,
  bomType: BomType,
  lineRows: (typeof bomLineItems.$inferInsert)[],
): Promise<void> => {
  if (lineRows.length === 0) return;
  await tx.orm
    .insert(bomLineItems)
    .values(await withDefaultCategories(tx, bomType, lineRows));
};

/**
 * Whether the project's RFQ has gone to an ordinary vendor — anyone but the API distributors.
 * The edits refuse past that point: a vendor quotes against the project as it was sent.
 */
const isSentToVendor = async (
  tx: DbClient,
  orgId: string,
  projectId: string,
): Promise<boolean> => {
  const [vendor] = await tx.orm
    .select({ id: rfqRecipients.vendorOrgId })
    .from(rfqRecipients)
    .innerJoin(organizations, eq(organizations.id, rfqRecipients.vendorOrgId))
    .where(
      and(
        eq(rfqRecipients.projectId, projectId),
        eq(rfqRecipients.orgId, orgId),
        notInArray(organizations.slug, [...DISTRIBUTOR_ORG_SLUGS]),
      ),
    )
    .limit(1);
  return Boolean(vendor);
};

export const createSourcingRepository = (db: DbClient) => ({
  /** The project's customer: owner org and creator. See project-parties.repository. */
  findCustomer: (projectId: string) =>
    createProjectPartiesRepository(db).findCustomer(projectId),
  /** Where the project was copied from, for its owner; null for an ordinary project. */
  findOrigin: (projectId: string, orgId: string) =>
    createProjectPartiesRepository(db).findOrigin(projectId, orgId),
  /**
   * Insert a project and attach one or more existing BOMs in one transaction. A
   * project is two rows: the `projects` supertype that owns the identity, and the
   * `sourcing_projects` detail that reuses that id — so the supertype goes in first and
   * its id is copied down. Everything else hangs off that id: the link to a BOM
   * lives on `bom_files.project_id`, so the BOMs are claimed next. The update's
   * WHERE enforces — atomically, so there's no TOCTOU race — that each BOM exists,
   * belongs to this org, and isn't already attached to another project. We then
   * require the number of rows claimed to equal the number of (distinct) ids asked
   * for; any shortfall means at least one BOM was missing, cross-org, or already
   * linked, so the whole thing rolls back.
   */
  createWithBoms: async (values: NewProject, bomFileIds: string[]): Promise<ProjectRow> =>
    db.transaction(async (tx) => {
      const uniqueIds = [...new Set(bomFileIds)];
      const [parent] = await tx.orm
        .insert(projects)
        .values({
          orgId: values.orgId,
          type: 'component_sourcing',
          createdByMembershipId: values.createdByMembershipId,
        })
        .returning({ id: projects.id });
      const [project] = await tx.orm
        .insert(sourcingProjects)
        .values({ ...values, id: parent.id })
        .returning();

      const linked = await tx.orm
        .update(bomFiles)
        .set({ projectId: project.id, updatedAt: new Date() })
        .where(
          and(
            inArray(bomFiles.id, uniqueIds),
            eq(bomFiles.orgId, values.orgId),
            isNull(bomFiles.projectId),
          ),
        )
        .returning({ id: bomFiles.id, updatedBom: bomFiles.updatedBom });

      if (linked.length !== uniqueIds.length) {
        throw createError(
          409,
          'One or more BOM files were not found or are already linked to a project',
          { code: 'BOM_NOT_LINKABLE' },
        );
      }

      // A document has no project link of its own any more, so the claim is mirrored as a
      // self-share — otherwise "all the paperwork for this project" would omit the BOM the
      // project was created FROM. Audience is the creating org on its customer face: this
      // path is mounted on the customer tree only, so the files are customer-side by
      // construction. A bom_files id IS its document's id (subtype of `documents`), so the
      // claimed ids can be reused directly. Inside this transaction, so it lands or rolls
      // back with the claim.
      await createDocumentsRepository(tx).createShares(
        {
          documentIds: linked.map((b) => b.id),
          sharedByOrgId: values.orgId,
          projectId: project.id,
          sharedByMembershipId: values.createdByMembershipId,
          audiences: [{ orgId: values.orgId, portalType: 'customer' }],
        },
        tx,
      );

      /*
       * Materialize the lines in the SAME transaction, so a created project always has them.
       * `updated_bom` (returned by the link-update above) is the frontend-normalized BOM
       * (validated by updateBomSchema): { mpn, quantity, manufacturer?, description?, ... }.
       *
       * WHO PRICES THEM depends on whether this project is about to be copied.
       *
       * A project the platform vendor receives is copied, and it is the COPY that gets
       * sourced — distributors quote it, and the price crosses back as the platform vendor's
       * own offer (note 40). So these lines are not work for the enrichment queue. They are
       * not finished either: a vendor really is quoting them, which is what
       * `awaiting_quote` says, and what the customer's progress screen shows.
       *
       * The platform vendor's OWN projects are not copied (there is nobody to copy them for),
       * so those keep the old behaviour and go straight into the queue.
       *
       * Decided in the same transaction that inserts the row, so there is no window in which
       * the worker could claim a line that is about to be somebody else's to price. A filter
       * on the claim could not close that window, because the copy is made after this commits.
       */
      const willBeCopied = await elecbitsIsRecipientOf(tx, values.orgId);
      /*
       * A non-electrical BOM is NEVER queued: there is no catalogue to look its lines up in, so
       * asking DigiKey about a tube of adhesive spends two API calls to arrive at the right answer
       * by accident. Settled as `no_source` at write time instead — the status a line reaches
       * anyway, minus the lookup.
       *
       * Deliberately NOT a new status value. `no_source` is already terminal, already excluded
       * from the in-flight guards (so freezing a quote still works), already ignored by the
       * orphan sweep, and already quotable by a vendor — 35 live lines carry 86 vendor offers on
       * it. A new value would have meant an `ALTER TYPE` whose value can never be dropped, plus a
       * contract change for every client that renders a status.
       *
       * The two causes are told apart by the PROJECT, not the line: `no_source` on an
       * `electrical` BOM means nobody stocks the part; on the others it means nobody looked.
       */
      // `?? DEFAULT_BOM_TYPE` is load-bearing, not defensive noise: `bom_type` has a column
      // default, which makes it OPTIONAL on insert, so a bare `!== 'electrical'` would read
      // `undefined` as a material BOM and settle a real electronic one as `no_source`.
      const initialBomType = values.bomType ?? DEFAULT_BOM_TYPE;
      const initialStatus =
        initialBomType !== 'electrical'
          ? 'no_source'
          : willBeCopied
            ? AWAITING_QUOTE_STATUS
            : DEFAULT_ENRICHMENT_STATUS;

      const lineRows = bomLineRowsFrom(linked, {
        orgId: values.orgId,
        projectId: project.id,
        bomType: initialBomType,
        enrichmentStatus: initialStatus,
      });

      if (lineRows.length > 0) {
        await tx.orm
          .insert(bomLineItems)
          .values(await withDefaultCategories(tx, initialBomType, lineRows));
      }

      // Elecbits (the default vendor) is an RFQ recipient of every project from the start.
      await addElecbitsRecipient(
        tx,
        parent.id,
        values.orgId,
        values.createdByMembershipId ?? null,
      );

      /*
       * THE INVARIANT: a project's lines reach the distributor APIs if and only if those
       * distributors are RFQ recipients of that project.
       *
       * The condition is the one `initialStatus` already decided above, which is why the call
       * sits here rather than anywhere else - the two must not be able to disagree:
       *
       *   no_source       non-electrical    the APIs are never asked     -> no rows
       *   awaiting_quote  willBeCopied      the COPY is asked, not this  -> the copy gets them
       *   pending         ours, electrical  the APIs ARE asked           -> rows, here
       *
       * The third case was the gap. Distributor sharing used to hang off the COPY step
       * (`project-copy.repository.ts`), so a project the platform vendor created for ITSELF got
       * priced by DigiKey and Mouser - their offers credited to their orgs - while their own
       * logins saw no such project, and `sharedWithVendor()` hid its demand from them too.
       *
       * `addDistributorRecipients` rather than `rfq.sendRfq`, deliberately: it does NOT stamp
       * `projects.shared_at`, so the project stays editable (note 40). It shares only to
       * distributors with an ACTIVE relationship, so it is a no-op for an org that has none,
       * and it is idempotent on (project_id, vendor_org_id).
       */
      if (initialBomType === 'electrical' && !willBeCopied) {
        await addDistributorRecipients(
          tx,
          parent.id,
          values.orgId,
          values.createdByMembershipId ?? null,
        );
      }

      return project;
    }),

  /** A project scoped to its org (tenant isolation on read). */
  findById: async (orgId: string, id: string): Promise<ProjectRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(sourcingProjects)
      .where(and(eq(sourcingProjects.id, id), eq(sourcingProjects.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  /**
   * The BOM files attached to a project (via bom_files.project_id), oldest first, with the name
   * and the size — the size lives on the `documents` row every BOM file details. Scoped by org so
   * a caller only ever sees their own org's BOMs.
   */
  findBomFiles: async (orgId: string, projectId: string): Promise<ProjectBomFile[]> =>
    db.orm
      .select({
        id: bomFiles.id,
        filename: bomFiles.filename,
        filesize: documents.filesize,
      })
      .from(bomFiles)
      .innerJoin(documents, eq(documents.id, bomFiles.id))
      .where(and(eq(bomFiles.projectId, projectId), eq(bomFiles.orgId, orgId)))
      .orderBy(asc(bomFiles.createdAt)),

  /** The platform vendor's org id, by slug — the same lookup `rfq` and `fab.quote` make. */
  findElecbitsOrgId: async (): Promise<string | undefined> => {
    const rows = await db.orm
      .select({ id: organizations.id })
      .from(organizations)
      .where(eq(organizations.slug, ELECBITS_ORG_SLUG))
      .limit(1);
    return rows[0]?.id;
  },

  /**
   * Rename a project or rewrite its description, unless an ordinary vendor already has its RFQ.
   *
   * "Ordinary" is everyone but the API distributors. DigiKey and Mouser are a default of how a
   * copy gets priced, not a decision anybody made, and they re-price on demand.
   *
   * Read from the recipients, not from `projects.shared_at`: that stamp is written by every
   * send through the RFQ endpoint, a hand-picked DigiKey included, so it would lock a project no
   * ordinary vendor has seen.
   *
   * The check and the write share a transaction with the project row locked. A first send
   * stamps that same row, so it waits for this edit instead of slipping between the two.
   */
  updateDetails: async (input: {
    orgId: string;
    projectId: string;
    name?: string;
    description?: string | null;
  }): Promise<'updated' | 'not_found' | 'sent_to_vendor'> =>
    db.transaction(async (tx) => {
      const { orgId, projectId } = input;

      const [locked] = await tx.orm
        .select({ id: projects.id })
        .from(projects)
        .where(and(eq(projects.id, projectId), eq(projects.orgId, orgId)))
        .for('update');
      if (!locked) return 'not_found';

      if (await isSentToVendor(tx, orgId, projectId)) return 'sent_to_vendor';

      // Through the sourcing row, so a fab or assembly project id is a 404 rather than an edit.
      const updated = await tx.orm
        .update(sourcingProjects)
        .set({
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(sourcingProjects.id, projectId), eq(sourcingProjects.orgId, orgId)))
        .returning({ id: sourcingProjects.id });
      return updated.length > 0 ? 'updated' : 'not_found';
    }),

  /** A sourcing project's BOM kind — what its rows are checked by. Undefined if there is none. */
  findBomType: async (orgId: string, projectId: string): Promise<BomType | undefined> => {
    const rows = await db.orm
      .select({ bomType: sourcingProjects.bomType })
      .from(sourcingProjects)
      .where(and(eq(sourcingProjects.id, projectId), eq(sourcingProjects.orgId, orgId)))
      .limit(1);
    return rows[0] ? (rows[0].bomType ?? DEFAULT_BOM_TYPE) : undefined;
  },

  /**
   * The BOM edit: save each edited file's BOM, rebuild the project's lines from all of its files,
   * and set its board count — in one transaction, so a refusal changes nothing.
   *
   * Every check runs before the first write: the vendor send, the PO/PI, lines still sourcing,
   * files that are not this project's, and a BOM that would build no line at all. The files the
   * caller did not send keep their saved BOM, and their lines are rebuilt from it with the rest.
   *
   * Deleting a line takes its quote lines and offers with it (cascade), so no price outlives the
   * line it was for, and an electrical project's new lines go back to `pending`, which is all the
   * enrichment worker polls for.
   *
   * Refused while any line is still `pending` or `fetching`: a worker holding one would write
   * its result onto a line this deletes. The edit is for a project whose sourcing has finished.
   *
   * The project row is locked, like `updateDetails`, so a first send to a vendor waits for this
   * rather than slipping between the check and the write.
   */
  replaceBom: async (input: {
    orgId: string;
    projectId: string;
    boardsCount: number;
    // Already merged by the caller, as the per-file save merges them.
    files: readonly { id: string; updatedBom: unknown; mergedSourceRows: unknown }[];
  }): Promise<
    | 'replaced'
    | 'not_found'
    | 'sent_to_vendor'
    | 'po_raised'
    | 'not_sourced'
    | 'file_not_on_project'
    | 'no_lines'
  > =>
    db.transaction(async (tx) => {
      const { orgId, projectId } = input;

      const [locked] = await tx.orm
        .select({ id: projects.id })
        .from(projects)
        .where(and(eq(projects.id, projectId), eq(projects.orgId, orgId)))
        .for('update');
      if (!locked) return 'not_found';

      if (await isSentToVendor(tx, orgId, projectId)) return 'sent_to_vendor';

      /*
       * A PO raised with anyone — DigiKey and Mouser included, which the vendor check above lets
       * through — freezes the lines: the PO is rendered live from the accepted offers on them, so
       * deleting the lines would rewrite a commitment already sent. Only a cancelled PO releases
       * them; a rejected one is revised and raised again under the same number.
       */
      const [po] = await tx.orm
        .select({ id: poPiAgreements.id })
        .from(poPiAgreements)
        .where(
          and(
            eq(poPiAgreements.projectId, projectId),
            eq(poPiAgreements.customerOrgId, orgId),
            ne(poPiAgreements.status, 'cancelled'),
          ),
        )
        .limit(1);
      if (po) return 'po_raised';

      // Through the sourcing row, so a fab or assembly project id is a 404 rather than an edit.
      const [project] = await tx.orm
        .select({ id: sourcingProjects.id, bomType: sourcingProjects.bomType })
        .from(sourcingProjects)
        .where(and(eq(sourcingProjects.id, projectId), eq(sourcingProjects.orgId, orgId)))
        .limit(1);
      if (!project) return 'not_found';

      const [inFlight] = await tx.orm
        .select({ id: bomLineItems.id })
        .from(bomLineItems)
        .where(
          and(
            eq(bomLineItems.projectId, projectId),
            eq(bomLineItems.orgId, orgId),
            inArray(bomLineItems.enrichmentStatus, ['pending', 'fetching']),
          ),
        )
        .limit(1);
      if (inFlight) return 'not_sourced';

      const saved = await tx.orm
        .select({ id: bomFiles.id, updatedBom: bomFiles.updatedBom })
        .from(bomFiles)
        .where(and(eq(bomFiles.projectId, projectId), eq(bomFiles.orgId, orgId)))
        .orderBy(asc(bomFiles.createdAt), asc(bomFiles.id));

      // Only this project's files: an id of another project, or of no project, is refused
      // rather than quietly saved somewhere the rebuild never reads.
      const savedIds = new Set(saved.map((bom) => bom.id));
      if (input.files.some((file) => !savedIds.has(file.id)))
        return 'file_not_on_project';

      // The project as it will be: each sent file's new BOM in its place, the rest as saved.
      const edited = new Map(input.files.map((file) => [file.id, file.updatedBom]));
      const boms = saved.map((bom) => ({
        id: bom.id,
        updatedBom: edited.get(bom.id) ?? bom.updatedBom,
      }));

      /*
       * The same rule creation applies: a non-electrical BOM has no catalogue to look its lines
       * up in, so they settle as `no_source`; an electrical one goes back to the queue. Only the
       * platform vendor's projects reach this, and those are never copied, so nothing waits
       * on another project's prices (`awaiting_quote`).
       */
      const bomType = project.bomType ?? DEFAULT_BOM_TYPE;
      const lineRows = bomLineRowsFrom(boms, {
        orgId,
        projectId,
        bomType,
        enrichmentStatus:
          bomType === 'electrical' ? DEFAULT_ENRICHMENT_STATUS : 'no_source',
      });
      // Checked before any write: a project left with no line has nothing to source or quote.
      if (lineRows.length === 0) return 'no_lines';

      // Every check has passed; from here on the edit is written.
      for (const file of input.files) {
        await tx.orm
          .update(bomFiles)
          .set({
            updatedBom: file.updatedBom,
            mergedSourceRows: file.mergedSourceRows,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(bomFiles.id, file.id),
              eq(bomFiles.orgId, orgId),
              eq(bomFiles.projectId, projectId),
            ),
          );
      }

      await tx.orm
        .delete(bomLineItems)
        .where(and(eq(bomLineItems.projectId, projectId), eq(bomLineItems.orgId, orgId)));
      await insertLineRows(tx, bomType, lineRows);

      // A multiplier, so 1 is its identity: forced to 1 off an electrical BOM, as at creation.
      await tx.orm
        .update(sourcingProjects)
        .set({
          boardsCount: bomType === 'electrical' ? input.boardsCount : 1,
          updatedAt: new Date(),
        })
        .where(
          and(eq(sourcingProjects.id, projectId), eq(sourcingProjects.orgId, orgId)),
        );

      return 'replaced';
    }),
});

export type SourcingRepository = ReturnType<typeof createSourcingRepository>;
