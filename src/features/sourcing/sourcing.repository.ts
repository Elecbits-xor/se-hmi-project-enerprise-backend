import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import createError from 'http-errors';
import type { DbClient } from '../../db/client.js';
import {
  bomFiles,
  bomLineItems,
  documents,
  materialCategories,
  sourcingProjects,
  organizations,
  projects,
} from '../../db/schema/index.js';
import {
  AWAITING_QUOTE_STATUS,
  DEFAULT_BOM_TYPE,
  type BomType,
  DEFAULT_ENRICHMENT_STATUS,
  ELECBITS_ORG_SLUG,
} from '../../shared/constants/constants.js';
import type { UpdateBomInput } from '../bom/bom.schema.js';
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
type UpdatedBomRow = UpdateBomInput['updatedBom'][number];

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
 * ONE mapping, called from both places a BOM becomes lines: creating a project with BOMs
 * attached, and attaching one to a project that already exists. The two differ in how they
 * resolve the BOM type and the starting enrichment status — which is why those arrive as
 * arguments — and in nothing else.
 *
 * They used to hold a copy each. The copies were identical, which is the dangerous kind: adding
 * a column to `bom_line_items` and updating one of them produces no type error and no failing
 * test, just lines that silently lack whatever the buyer typed, on whichever path they did not
 * edit. The third writer, `project-copy.repository.ts`, is deliberately NOT folded in here — it
 * maps row-to-row rather than parse-to-row, and which fields travel to a copy is a decision per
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

  /**
   * The platform vendor's org id, by slug — the same lookup `rfq` and `fab.quote` already make.
   *
   * Used only by the rollout gate on the update endpoint. When that opens to every customer this
   * goes with it.
   */
  findElecbitsOrgId: async (): Promise<string | undefined> => {
    const rows = await db.orm
      .select({ id: organizations.id })
      .from(organizations)
      .where(eq(organizations.slug, ELECBITS_ORG_SLUG))
      .limit(1);
    return rows[0]?.id;
  },

  /**
   * Whether the project has been sent to a vendor, and so is frozen.
   *
   * `projects.shared_at`, not a count of `rfq_recipients`. Every project gets Elecbits as a
   * recipient at creation — the platform's default vendor, not a decision the customer made — so
   * a count would report every project as shared from birth. The stamp is written by the share
   * action alone, and never cleared, so the lock cannot be reopened by removing recipients.
   */
  findSharedAt: async (
    orgId: string,
    projectId: string,
  ): Promise<Date | null | undefined> => {
    const rows = await db.orm
      .select({ sharedAt: projects.sharedAt })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.orgId, orgId)))
      .limit(1);
    return rows[0]?.sharedAt;
  },

  /**
   * Apply a project edit in one transaction.
   *
   * The caller's act is a single one — shape the project into what is actually being bought, then
   * share it — so a half-applied version of it is a state nobody asked for.
   *
   * Ids are checked against the project BEFORE anything is written. A body naming someone else's
   * line must change nothing at all: applying the rest and ignoring the stray would leave the
   * caller believing in a change they never got. The same holds for a BOM that cannot be
   * claimed — one bad id in the list attaches none of them.
   *
   * Order within the transaction is load-bearing: quantities, then removals, then the BOMs.
   * That is what makes "swap the BOM" a single request rather than a sequence with a window
   * in the middle where the project has neither the old file nor the new one.
   */
  applyUpdate: async (input: {
    projectId: string;
    orgId: string;
    name?: string;
    description?: string | null;
    lines?: { lineId: string; quantity: number }[];
    removeLineIds?: string[];
    /** BOMs to claim for this project, uploaded already and not on any project yet. */
    bomFileIds?: string[];
    /** Whoever is making the change — recorded on the document share the claim writes. */
    membershipId?: string | null;
  }): Promise<void> =>
    db.transaction(async (tx) => {
      const { projectId, orgId } = input;
      const now = new Date();

      const lineIds = [
        ...(input.lines ?? []).map((line) => line.lineId),
        ...(input.removeLineIds ?? []),
      ];
      if (lineIds.length > 0) {
        const owned = await tx.orm
          .select({ id: bomLineItems.id })
          .from(bomLineItems)
          .where(
            and(
              eq(bomLineItems.projectId, projectId),
              eq(bomLineItems.orgId, orgId),
              inArray(bomLineItems.id, lineIds),
            ),
          );
        const ownedIds = new Set(owned.map((line) => line.id));
        const unknown = lineIds.filter((id) => !ownedIds.has(id));
        if (unknown.length > 0) {
          throw createError(404, 'Some lines are not on this project', {
            code: 'LINE_NOT_ON_PROJECT',
            details: { lineIds: unknown },
          });
        }
      }

      if (input.lines && input.lines.length > 0) {
        /*
         * One statement rather than a loop: a BOM edit routinely restrikes every line, and a
         * round trip per line would hold the transaction open for the length of the BOM.
         *
         * Changing a quantity does not invalidate distributor pricing — the component cache
         * holds every packaging variation and the per-line selector picks the fitting one at the
         * line's quantity. A vendor's own quote IS bound to the quantity it was given, which is
         * why this endpoint is shut once the project has been shared.
         */
        const values = input.lines.map(
          (line) => sql`(${line.lineId}::uuid, ${line.quantity}::int)`,
        );
        await tx.orm.execute(sql`
          update ${bomLineItems} as li
             set quantity = v.quantity, updated_at = ${now}
            from (values ${sql.join(values, sql`, `)}) as v(id, quantity)
           where li.id = v.id
             and li.project_id = ${projectId}::uuid
             and li.org_id = ${orgId}::uuid
        `);
      }

      if (input.removeLineIds && input.removeLineIds.length > 0) {
        await tx.orm
          .delete(bomLineItems)
          .where(
            and(
              eq(bomLineItems.projectId, projectId),
              eq(bomLineItems.orgId, orgId),
              inArray(bomLineItems.id, input.removeLineIds),
            ),
          );
      }

      /*
       * Attaching BOMs comes AFTER the line removals, so that "swap the BOM" is one request:
       * strike the old file's lines, drop the file through the upload delete, attach the new one.
       *
       * The other half of `createWithBoms`. A BOM upload leaves `bom_files.project_id` NULL and
       * creates no line items, and until this existed the only thing that claimed such a file was
       * project creation — so a project's BOM was fixed for life.
       *
       * Every step below mirrors `createWithBoms` deliberately, including the ones that look
       * incidental: the claim's `IS NULL` guard, the document self-share, and reading lines from
       * `updated_bom` rather than `extracted_bom`. Two paths that build the same rows differently
       * is how the two drift.
       */
      if (input.bomFileIds && input.bomFileIds.length > 0) {
        const uniqueIds = [...new Set(input.bomFileIds)];

        // Atomically: the file exists, belongs to this org, and is not already on another
        // project. `IS NULL` is what stops a BOM being taken off the project it belongs to —
        // without it this would be a way to move another project's files.
        const linked = await tx.orm
          .update(bomFiles)
          .set({ projectId, updatedAt: now })
          .where(
            and(
              inArray(bomFiles.id, uniqueIds),
              eq(bomFiles.orgId, orgId),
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

        // Mirrored as a self-share exactly as creation does it, or "all the paperwork for this
        // project" would list the BOMs it was created from and silently omit the ones added
        // afterwards.
        await createDocumentsRepository(tx).createShares(
          {
            documentIds: linked.map((b) => b.id),
            sharedByOrgId: orgId,
            projectId,
            sharedByMembershipId: input.membershipId ?? undefined,
            audiences: [{ orgId, portalType: 'customer' }],
          },
          tx,
        );

        /*
         * The project's BOM kind decides whether these lines are queued at all. Read here rather
         * than passed in, because it is a property of the project being attached TO, not of the
         * request — and a caller cannot be trusted to restate it.
         *
         * Without this, attaching a BOM to a mechanical project later would queue its lines and
         * send a tube of adhesive to DigiKey, while the same file attached at creation would not.
         */
        const [attachTo] = await tx.orm
          .select({ bomType: sourcingProjects.bomType })
          .from(sourcingProjects)
          .where(
            and(eq(sourcingProjects.id, projectId), eq(sourcingProjects.orgId, orgId)),
          )
          .limit(1);
        const attachedBomType = attachTo?.bomType ?? DEFAULT_BOM_TYPE;
        const attachedStatus =
          attachedBomType === 'electrical' ? DEFAULT_ENRICHMENT_STATUS : 'no_source';

        // Mirrors `createWithBoms`: queued for an electrical BOM, settled `no_source` for the
        // others (D5). A BOM attached to a project has to behave the same way as the BOM the
        // project was created from — anything else means the same file on the same project gets
        // priced or not depending on how it arrived. Sharing the mapping is what keeps the rest
        // of the row identical between the two paths.
        const lineRows = bomLineRowsFrom(linked, {
          orgId,
          projectId,
          bomType: attachedBomType,
          enrichmentStatus: attachedStatus,
        });

        if (lineRows.length > 0) {
          await tx.orm
            .insert(bomLineItems)
            .values(await withDefaultCategories(tx, attachedBomType, lineRows));
        }
      }

      if (input.name !== undefined || input.description !== undefined) {
        await tx.orm
          .update(sourcingProjects)
          .set({
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.description !== undefined
              ? { description: input.description }
              : {}),
            updatedAt: now,
          })
          .where(
            and(eq(sourcingProjects.id, projectId), eq(sourcingProjects.orgId, orgId)),
          );
      }
    }),
});

export type SourcingRepository = ReturnType<typeof createSourcingRepository>;
