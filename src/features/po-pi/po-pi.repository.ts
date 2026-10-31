import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  notInArray,
  sql,
  type SQL,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbClient } from '../../db/client.js';
import { allocateOrgCode } from '../org-codes/org-code.repository.js';
import {
  assemblyProjects,
  boxbuildProjects,
  sourcingProjects,
  fabProjects,
  memberships,
  organizations,
  poPiAgreements,
  projects,
  users,
} from '../../db/schema/index.js';
import type { PoPiAgreementRow } from '../../db/schema/po-pi.js';
import type {
  BomType,
  PoPiStatus,
  ProjectType,
} from '../../shared/constants/constants.js';
import { syncAcceptedRecipient } from '../rfq/rfq.repository.js';

// Aliased tables for the detail fetch: both orgs, and each transition's actor resolved to a name
// (membership -> user). Module-level so the column refs and the joins share the same alias objects.
const vendorOrg = alias(organizations, 'po_pi_vendor_org');
const customerOrg = alias(organizations, 'po_pi_customer_org');
const issuedMem = alias(memberships, 'po_pi_issued_mem');
const issuedUsr = alias(users, 'po_pi_issued_usr');
const poRespMem = alias(memberships, 'po_pi_po_resp_mem');
const poRespUsr = alias(users, 'po_pi_po_resp_usr');
const piIssMem = alias(memberships, 'po_pi_pi_iss_mem');
const piIssUsr = alias(users, 'po_pi_pi_iss_usr');
const piRespMem = alias(memberships, 'po_pi_pi_resp_mem');
const piRespUsr = alias(users, 'po_pi_pi_resp_usr');

const DETAIL_COLUMNS = {
  ...getTableColumns(poPiAgreements),
  vendorOrgName: vendorOrg.name,
  customerOrgName: customerOrg.name,
  issuedByName: issuedUsr.fullName,
  poRespondedByName: poRespUsr.fullName,
  piIssuedByName: piIssUsr.fullName,
  piRespondedByName: piRespUsr.fullName,
};

/** The detail fetch, joined to both orgs + each actor's name — awaits a `.where(...)` from the
 *  caller. Shared by find-by-pair and find-latest so the 10 joins live in one place. */
const selectDetail = (db: DbClient) =>
  db.orm
    .select(DETAIL_COLUMNS)
    .from(poPiAgreements)
    .innerJoin(vendorOrg, eq(vendorOrg.id, poPiAgreements.vendorOrgId))
    .innerJoin(customerOrg, eq(customerOrg.id, poPiAgreements.customerOrgId))
    .leftJoin(issuedMem, eq(issuedMem.id, poPiAgreements.issuedByMembershipId))
    .leftJoin(issuedUsr, eq(issuedUsr.id, issuedMem.userId))
    .leftJoin(poRespMem, eq(poRespMem.id, poPiAgreements.poRespondedByMembershipId))
    .leftJoin(poRespUsr, eq(poRespUsr.id, poRespMem.userId))
    .leftJoin(piIssMem, eq(piIssMem.id, poPiAgreements.piIssuedByMembershipId))
    .leftJoin(piIssUsr, eq(piIssUsr.id, piIssMem.userId))
    .leftJoin(piRespMem, eq(piRespMem.id, poPiAgreements.piRespondedByMembershipId))
    .leftJoin(piRespUsr, eq(piRespUsr.id, piRespMem.userId));

/**
 * Data access for the PO→PI handshake (po_pi_agreements). One row per (project, vendor); the
 * lifecycle is driven by status-precondition UPDATEs (optimistic concurrency), so a transition
 * that no longer applies matches 0 rows and the caller maps it to a 409. The `pi_accepted`
 * transition also flips the vendor's RFQ recipient to `accepted` in the same transaction — the
 * one place that status is set (a vendor is `accepted` only once the whole deal is done).
 */

/** Terminal statuses — a row here is done and can be reset + re-issued by a fresh PO. */
const TERMINAL: readonly PoPiStatus[] = ['po_rejected', 'pi_rejected', 'cancelled'];

/** An agreement row joined to both orgs' names + each transition actor's name — for the
 *  single-agreement (detail) responses. Actor names are null until that step / if the member is
 *  gone or unnamed. */
export type PoPiAgreementDetailRow = PoPiAgreementRow & {
  vendorOrgName: string;
  customerOrgName: string;
  issuedByName: string | null;
  poRespondedByName: string | null;
  piIssuedByName: string | null;
  piRespondedByName: string | null;
};

/** A list row: the agreement's state + its project summary + BOTH orgs (shown explicitly so the
 *  same shape serves the customer and vendor lists). */
/**
 * Which end of an agreement the READING org is on.
 *
 * `customer` issued the PO, `vendor` answers it with the PI. Constant on a portal tree, where the
 * face already decides it.
 */
export type PoPiSide = 'customer' | 'vendor';

export interface PoPiListRow {
  side: PoPiSide;
  id: string;
  poNumber: string | null;
  piNumber: string | null;
  status: PoPiStatus;
  projectId: string;
  projectType: ProjectType;
  projectName: string;
  /** The BOM kind, for a sourcing project only — null for every other kind, because
   *  `sourcing_projects` is left-joined and only it has the column. */
  bomType: BomType | null;
  customerOrgId: string;
  customerOrgName: string;
  vendorOrgId: string;
  vendorOrgName: string;
  poIssuedAt: Date | null;
  poRespondedAt: Date | null;
  piIssuedAt: Date | null;
  piRespondedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Escape LIKE/ILIKE metacharacters so a user's `%`/`_` match literally. */
const likePattern = (term: string): string =>
  `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

/** Coalesced project name across the detail tables (exactly one is non-null per project). */
const projectName = sql<string>`coalesce(${sourcingProjects.name}, ${assemblyProjects.name}, ${fabProjects.name}, ${boxbuildProjects.projectName})`;
const projectDescription = sql<
  string | null
>`coalesce(${sourcingProjects.description}, ${assemblyProjects.description}, ${fabProjects.description}, ${boxbuildProjects.description})`;

/**
 * The normalized half of a document number — what `po_number_key` and `pi_number_key` store, and
 * what the per-org uniqueness is actually computed from. Generated numbers are already normalized;
 * deriving the key through one function anyway means the two sides cannot drift.
 */
const numberKey = (value: string): string => value.trim().toLowerCase();

/**
 * Serialise the writes that commit a project commercially — accepting a quote and issuing a PO —
 * so each checks and writes against the other's COMMITTED state. Without it, an accept can pass
 * its "no PO yet" check a moment before a PO lands and then move the accept away from the vendor
 * that PO was raised against.
 *
 * An advisory lock rather than a row lock because the two writers share no row: the accept writes
 * the kind's quote sheet, the PO writes `po_pi_agreements`. Keyed on the project, so it is the same
 * lock for every project kind. Transaction-scoped — released at commit, which is what guarantees
 * the second writer sees the first one's write. Must run inside a transaction.
 */
export const lockProjectCommercials = async (
  tx: DbClient,
  projectId: string,
): Promise<void> => {
  await tx.orm.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`${projectId}:commercial`}))`,
  );
};

/** The service's preconditions for issuing a PO, run under `lockProjectCommercials`. May throw,
 *  which rolls the issue back. */
export interface IssuePoRules {
  assertIssuable: () => Promise<void>;
}

export const createPoPiRepository = (db: DbClient) => ({
  /** The agreement for a (project, vendor) pair, if any. */
  findByProjectVendor: async (
    projectId: string,
    vendorOrgId: string,
  ): Promise<PoPiAgreementRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(poPiAgreements)
      .where(
        and(
          eq(poPiAgreements.projectId, projectId),
          eq(poPiAgreements.vendorOrgId, vendorOrgId),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /** The NON-TERMINAL agreement for a project, if any — the single-active guard (a new PO is
   *  refused while one exists) and the un-select lock (§4.2). At most one by construction. */
  /**
   * The vendors holding a LIVE agreement on this project.
   *
   * Their baskets are committed, so no line may move into or out of them — while every other
   * vendor's lines stay editable. The project-wide version of this question froze a whole project
   * because one vendor had a PO, which is exactly what mixed sourcing must not do
   * (docs/23 §10).
   */
  findActiveVendorOrgIds: async (projectId: string): Promise<string[]> => {
    const rows = await db.orm
      .selectDistinct({ vendorOrgId: poPiAgreements.vendorOrgId })
      .from(poPiAgreements)
      .where(
        and(
          eq(poPiAgreements.projectId, projectId),
          notInArray(poPiAgreements.status, [...TERMINAL]),
        ),
      );
    return rows.map((r) => r.vendorOrgId);
  },

  /** The live agreement for one (project, vendor) — what checkout gates on. `findActiveByProject`
   *  answers "does this project have any", which stops being the right question once a project can
   *  carry one per vendor. */
  findActiveByProjectVendor: async (
    projectId: string,
    vendorOrgId: string,
  ): Promise<PoPiAgreementRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(poPiAgreements)
      .where(
        and(
          eq(poPiAgreements.projectId, projectId),
          eq(poPiAgreements.vendorOrgId, vendorOrgId),
          notInArray(poPiAgreements.status, [...TERMINAL]),
        ),
      )
      .limit(1);
    return rows[0];
  },

  findActiveByProject: async (
    projectId: string,
  ): Promise<PoPiAgreementRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(poPiAgreements)
      .where(
        and(
          eq(poPiAgreements.projectId, projectId),
          // `notInArray`, not a raw `<> all(...)`: interpolating a JS array into an `sql`
          // template expands it to a comma-separated parameter LIST, which Postgres reads as
          // a row constructor and rejects with `42809 op ANY/ALL (array) requires array on
          // right side`. The builder emits a real `not in (...)` instead.
          notInArray(poPiAgreements.status, [...TERMINAL]),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /** One agreement by (project, vendor), with both org names + actor names — the vendor detail
   *  view. */
  findRenderableByProjectVendor: async (
    projectId: string,
    vendorOrgId: string,
  ): Promise<PoPiAgreementDetailRow | undefined> => {
    const rows = await selectDetail(db)
      .where(
        and(
          eq(poPiAgreements.projectId, projectId),
          eq(poPiAgreements.vendorOrgId, vendorOrgId),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /** EVERY agreement on a project (any status), with both org names + actor names — the
   *  customer's per-project view. Newest first, scoped by the customer org.
   *
   *  A list because a component-sourcing project is bought from several vendors at once and each
   *  gets its own agreement. It previously took the most recently updated one, which returned an
   *  arbitrary one of N with no sign the others existed. Fabrication and assembly have at most
   *  one, so they are unaffected in substance. */
  findRenderableByProject: async (
    customerOrgId: string,
    projectId: string,
  ): Promise<PoPiAgreementDetailRow[]> =>
    selectDetail(db)
      .where(
        and(
          eq(poPiAgreements.projectId, projectId),
          eq(poPiAgreements.customerOrgId, customerOrgId),
        ),
      )
      .orderBy(desc(poPiAgreements.updatedAt), desc(poPiAgreements.id)),

  /**
   * Issue a PO: insert `po_issued`, or RESET an existing terminal row for the pair (a prior
   * reject/cancel) back to `po_issued` — clearing every responder/PI field and stamping a fresh
   * `po_issued_at`, so the prior attempt isn't mistaken for the new one.
   *
   * The service's preconditions — the vendor still holds the accepted quote, and no agreement for
   * the pair is live — run under `lockProjectCommercials`, not before it. The upsert below has no
   * status condition, so it would reset a LIVE agreement just as readily as a terminal one; the
   * preconditions are only safe against a concurrent accept or a second PO if nothing can land
   * between them and the write.
   */
  issuePo: async (
    input: {
      projectId: string;
      customerOrgId: string;
      vendorOrgId: string;
      membershipId: string;
      // Buyer snapshot frozen at PO-issue.
      billingSnapshot: unknown;
      shippingSnapshot: unknown;
      placeOfSupply: string | null;
      buyerTaxId: string | null;
      buyerTaxIdType: string | null;
      /** `YYYY-MM-DD`, or null when the buyer stated no date. */
      requiredDeliveryDate: string | null;
      // Always supplied — the issue schemas require the id. The COLUMN stays nullable for
      // agreements issued before terms existed.
      buyerTermsSnapshot: Record<string, unknown>;
    },
    rules: IssuePoRules,
  ): Promise<PoPiAgreementRow> =>
    db.transaction(async (tx) => {
      await lockProjectCommercials(tx, input.projectId);
      await rules.assertIssuable();

      const now = new Date();
      const buyer = {
        buyerTermsSnapshot: input.buyerTermsSnapshot,
        billingSnapshot: input.billingSnapshot,
        shippingSnapshot: input.shippingSnapshot,
        placeOfSupply: input.placeOfSupply,
        buyerTaxId: input.buyerTaxId,
        buyerTaxIdType: input.buyerTaxIdType,
        // Re-stated on a re-issue, like the snapshots above and unlike the number: a buyer who
        // moved the date between a rejected PO and this one meant the new date to apply.
        requiredDeliveryDate: input.requiredDeliveryDate,
      };

      // Does this pair already hold a number? A rejected PO raised again is the SAME commitment
      // revised, so it keeps the number the customer has already quoted to their vendor and
      // their own finance team. Read first rather than allocating unconditionally: the counter
      // would otherwise advance on every re-issue and leave gaps in a document series that a
      // buyer's auditor reads as missing paperwork.
      const [existing] = await tx.orm
        .select({ poNumber: poPiAgreements.poNumber })
        .from(poPiAgreements)
        .where(
          and(
            eq(poPiAgreements.projectId, input.projectId),
            eq(poPiAgreements.vendorOrgId, input.vendorOrgId),
          ),
        )
        .limit(1);

      const poNumber =
        existing?.poNumber ?? (await allocateOrgCode(tx, input.customerOrgId, 'po', now));

      const [row] = await tx.orm
        .insert(poPiAgreements)
        .values({
          projectId: input.projectId,
          customerOrgId: input.customerOrgId,
          vendorOrgId: input.vendorOrgId,
          status: 'po_issued',
          issuedByMembershipId: input.membershipId,
          poIssuedAt: now,
          poNumber,
          poNumberKey: numberKey(poNumber),
          ...buyer,
        })
        .onConflictDoUpdate({
          target: [poPiAgreements.projectId, poPiAgreements.vendorOrgId],
          set: {
            status: 'po_issued',
            issuedByMembershipId: input.membershipId,
            poIssuedAt: now,
            // Keep whatever number the row already carries; only fill it when there is none,
            // which is an agreement raised before numbering existed. `poNumber` here is the
            // existing one on the re-issue path, so this is a no-op write in the normal case.
            poNumber: sql`coalesce(${poPiAgreements.poNumber}, excluded.po_number)`,
            poNumberKey: sql`coalesce(${poPiAgreements.poNumberKey}, excluded.po_number_key)`,
            ...buyer, // re-freeze the buyer snapshot from the current selection
            // Reset the prior attempt.
            poRespondedByMembershipId: null,
            poRespondedAt: null,
            piIssuedByMembershipId: null,
            piIssuedAt: null,
            piRespondedByMembershipId: null,
            piRespondedAt: null,
            poRejectionNote: null,
            piRejectionNote: null,
            poDocumentKey: null,
            piDocumentKey: null,
            // Seller side is re-set at the next PI-issue.
            sellerTaxId: null,
            sellerTaxIdType: null,
            sellerBillingSnapshot: null,
            sellerShipFromSnapshot: null,
            sellerTermsSnapshot: null,
            /*
             * The date the vendor COMMITTED to on the invoice this re-issue supersedes. Cleared
             * with the rest of their side: re-raising over a rejected PI would otherwise hand
             * both portals a delivery promise made against an agreement that no longer stands.
             *
             * The numbers above are deliberately kept and these are deliberately cleared, which
             * is the same rule either way — an identity survives a re-issue, a statement does
             * not.
             */
            committedDeliveryDate: null,
            updatedAt: now,
          },
        })
        .returning();
      return row;
    }),

  /** Vendor accepts the PO (`po_issued → po_accepted`). Undefined if not in `po_issued`. */
  acceptPo: async (
    id: string,
    membershipId: string,
  ): Promise<PoPiAgreementRow | undefined> => {
    const [row] = await db.orm
      .update(poPiAgreements)
      .set({
        status: 'po_accepted',
        poRespondedByMembershipId: membershipId,
        poRespondedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(poPiAgreements.id, id), eq(poPiAgreements.status, 'po_issued')))
      .returning();
    return row;
  },

  /** Vendor rejects the PO (`po_issued → po_rejected`) with a reason. Terminal; the customer
   *  re-selects. Undefined if not in `po_issued`. */
  rejectPo: async (
    id: string,
    membershipId: string,
    note: string,
  ): Promise<PoPiAgreementRow | undefined> => {
    const [row] = await db.orm
      .update(poPiAgreements)
      .set({
        status: 'po_rejected',
        poRespondedByMembershipId: membershipId,
        poRespondedAt: new Date(),
        poRejectionNote: note,
        updatedAt: new Date(),
      })
      .where(and(eq(poPiAgreements.id, id), eq(poPiAgreements.status, 'po_issued')))
      .returning();
    return row;
  },

  /** Vendor issues the PI (`po_accepted → pi_issued`), freezing the SELLER tax identity from the
   *  vendor's chosen billing profile. Undefined if not in `po_accepted`. */
  issuePi: async (input: {
    id: string;
    membershipId: string;
    sellerTaxId: string | null;
    sellerTaxIdType: string | null;
    /** `YYYY-MM-DD`, or null when the vendor stated no date. */
    committedDeliveryDate: string | null;
    sellerBillingSnapshot: Record<string, unknown>;
    sellerShipFromSnapshot: Record<string, unknown>;
    // Always supplied; see the note on issuePo's input.
    sellerTermsSnapshot: Record<string, unknown>;
  }): Promise<PoPiAgreementRow | undefined> =>
    db.transaction(async (tx) => {
      const now = new Date();

      /**
       * Read the row under a LOCK before numbering it. Two vendor members clicking "issue PI" at
       * once would otherwise both pass the status check and both allocate, burning a number and
       * leaving a hole an auditor reads as missing paperwork. The lock also gives us the vendor
       * org — the PI is numbered from the SELLER's counter, and `input` carries only the id.
       *
       * The status is checked here rather than only in the `where` below so a losing writer stops
       * before it touches the counter at all.
       */
      const [locked] = await tx.orm
        .select({
          vendorOrgId: poPiAgreements.vendorOrgId,
          status: poPiAgreements.status,
          piNumber: poPiAgreements.piNumber,
        })
        .from(poPiAgreements)
        .where(eq(poPiAgreements.id, input.id))
        .for('update')
        .limit(1);

      if (!locked || locked.status !== 'po_accepted') return undefined;

      /**
       * A re-issued PI keeps the number it already carries, exactly as a re-issued PO does: the
       * vendor has quoted it to the customer and to their own finance team, and allocating again
       * would advance the counter for a document that is being revised, not replaced.
       */
      const piNumber =
        locked.piNumber ?? (await allocateOrgCode(tx, locked.vendorOrgId, 'pi', now));

      const [row] = await tx.orm
        .update(poPiAgreements)
        .set({
          status: 'pi_issued',
          piIssuedByMembershipId: input.membershipId,
          piIssuedAt: now,
          piNumber,
          piNumberKey: numberKey(piNumber),
          sellerTaxId: input.sellerTaxId,
          sellerTaxIdType: input.sellerTaxIdType,
          // Re-frozen on every issue, unlike the number above: a vendor who corrected their
          // address between a rejected PI and this one meant the correction to appear.
          sellerBillingSnapshot: input.sellerBillingSnapshot,
          sellerShipFromSnapshot: input.sellerShipFromSnapshot,
          sellerTermsSnapshot: input.sellerTermsSnapshot,
          committedDeliveryDate: input.committedDeliveryDate,
          updatedAt: now,
        })
        .where(
          and(eq(poPiAgreements.id, input.id), eq(poPiAgreements.status, 'po_accepted')),
        )
        .returning();
      return row;
    }),

  /**
   * Customer accepts the PI (`pi_issued → pi_accepted`) — the deal is set. In the SAME transaction
   * the vendor's RFQ recipient is flipped to `accepted` (the one place that status is set).
   * Undefined if not in `pi_issued`.
   */
  acceptPi: async (
    id: string,
    membershipId: string,
  ): Promise<PoPiAgreementRow | undefined> =>
    db.transaction(async (tx) => {
      const [row] = await tx.orm
        .update(poPiAgreements)
        .set({
          status: 'pi_accepted',
          piRespondedByMembershipId: membershipId,
          piRespondedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(and(eq(poPiAgreements.id, id), eq(poPiAgreements.status, 'pi_issued')))
        .returning();
      if (!row) return undefined;
      await syncAcceptedRecipient(tx, row.projectId, null, row.vendorOrgId);
      return row;
    }),

  /** Customer rejects the PI (`pi_issued → pi_rejected`) with a reason. Terminal; the customer
   *  re-selects. Undefined if not in `pi_issued`. */
  rejectPi: async (
    id: string,
    membershipId: string,
    note: string,
  ): Promise<PoPiAgreementRow | undefined> => {
    const [row] = await db.orm
      .update(poPiAgreements)
      .set({
        status: 'pi_rejected',
        piRespondedByMembershipId: membershipId,
        piRespondedAt: new Date(),
        piRejectionNote: note,
        updatedAt: new Date(),
      })
      .where(and(eq(poPiAgreements.id, id), eq(poPiAgreements.status, 'pi_issued')))
      .returning();
    return row;
  },

  /** The VENDOR's paginated list: agreements (POs) issued to this vendor. Optional status +
   *  name/description search. Newest first by default. */
  listForVendor: async (
    vendorOrgId: string,
    opts: PoPiListOpts,
  ): Promise<{ rows: PoPiListRow[]; total: number }> =>
    listAgreements(db, {
      scope: eq(poPiAgreements.vendorOrgId, vendorOrgId),
      side: sql<PoPiSide>`'vendor'::text`,
      ...opts,
    }),

  /** The CUSTOMER's paginated list: all their agreements. */
  listForCustomer: async (
    customerOrgId: string,
    opts: PoPiListOpts,
  ): Promise<{ rows: PoPiListRow[]; total: number }> =>
    listAgreements(db, {
      scope: eq(poPiAgreements.customerOrgId, customerOrgId),
      side: sql<PoPiSide>`'customer'::text`,
      ...opts,
    }),

  /**
   * What the printed document needs to know about the project itself — its name and, on a
   * sourcing project, which kind of BOM it holds.
   *
   * The name lives on each kind's own table, never on `projects`, so this reaches all four
   * through left joins and coalesces. Reuses the same `projectName` fragment the agreement list
   * sorts and searches on, so the paper and the list can never disagree about what a project is
   * called.
   *
   * `bomType` rides along because the sourcing table is ALREADY joined here for the name — it
   * costs one more select key rather than another read.
   *
   * The document needs it to name what it is listing: an `other` BOM's lines are items a
   * customer typed, a mechanical BOM's are parts, and calling either of them "Component Types"
   * is the same error the deleted `componentMaterial: 'Component'` constant made one level down.
   * Null on the other three kinds, which have no BOM.
   *
   * The project's own `type` is deliberately NOT returned, though it sits in the same row: both
   * callers already hold it from the gate that let them in, where it is non-null and has been
   * checked against the resolver registry. A second copy here could only be the weaker one.
   */
  findProjectHeader: async (
    projectId: string,
  ): Promise<{ name: string | null; bomType: BomType | null }> => {
    const rows = await db.orm
      .select({ name: projectName, bomType: sourcingProjects.bomType })
      .from(projects)
      .leftJoin(sourcingProjects, eq(sourcingProjects.id, projects.id))
      .leftJoin(assemblyProjects, eq(assemblyProjects.id, projects.id))
      .leftJoin(fabProjects, eq(fabProjects.id, projects.id))
      .leftJoin(boxbuildProjects, eq(boxbuildProjects.id, projects.id))
      .where(eq(projects.id, projectId))
      .limit(1);
    return { name: rows[0]?.name ?? null, bomType: rows[0]?.bomType ?? null };
  },

  /**
   * Record the PDF just generated for one side of an agreement. The hash of the model it was
   * rendered from is on the document row itself (`documents.content_hash`), written with the file
   * it describes, so the two cannot be split.
   */
  saveGeneratedDocument: async (
    agreementId: string,
    kind: 'po' | 'pi',
    input: { documentId: string },
  ): Promise<void> => {
    await db.orm
      .update(poPiAgreements)
      .set(
        kind === 'po'
          ? { poDocumentId: input.documentId }
          : { piDocumentId: input.documentId },
      )
      .where(eq(poPiAgreements.id, agreementId));
  },
});

/** The paging and filtering every agreement list takes. Identical on both, so it is named once
 *  rather than repeated per entry point. */
type PoPiListOpts = {
  status?: PoPiStatus;
  type?: ProjectType;
  search?: string;
  sort: 'asc' | 'desc';
  limit: number;
  offset: number;
};

/**
 * Shared list query for every side — the joins, the search and the ordering are one question asked
 * from different ends, and both orgs are always returned (the customer sees the vendor, the vendor
 * sees the customer). `side` travels with the scope so the row says which end matched.
 */
const listAgreements = async (
  db: DbClient,
  opts: PoPiListOpts & {
    scope: SQL | undefined;
    side: SQL<PoPiSide>;
  },
): Promise<{ rows: PoPiListRow[]; total: number }> => {
  const dir = opts.sort === 'asc' ? asc : desc;
  const scope = and(
    opts.scope,
    opts.status ? eq(poPiAgreements.status, opts.status) : undefined,
    opts.type ? eq(projects.type, opts.type) : undefined,
    // The document numbers too: a PO or PI number is what people quote back at each other.
    opts.search
      ? sql`(${projectName} ILIKE ${likePattern(opts.search)} OR ${projectDescription} ILIKE ${likePattern(opts.search)} OR ${poPiAgreements.poNumber} ILIKE ${likePattern(opts.search)} OR ${poPiAgreements.piNumber} ILIKE ${likePattern(opts.search)})`
      : undefined,
  );

  const [rows, [{ total }]] = await Promise.all([
    db.orm
      .select({
        side: opts.side,
        id: poPiAgreements.id,
        poNumber: poPiAgreements.poNumber,
        piNumber: poPiAgreements.piNumber,
        status: poPiAgreements.status,
        projectId: projects.id,
        projectType: projects.type,
        projectName,
        // Already left-joined below for the name coalesce.
        bomType: sourcingProjects.bomType,
        customerOrgId: customerOrg.id,
        customerOrgName: customerOrg.name,
        vendorOrgId: vendorOrg.id,
        vendorOrgName: vendorOrg.name,
        poIssuedAt: poPiAgreements.poIssuedAt,
        poRespondedAt: poPiAgreements.poRespondedAt,
        piIssuedAt: poPiAgreements.piIssuedAt,
        piRespondedAt: poPiAgreements.piRespondedAt,
        createdAt: poPiAgreements.createdAt,
        updatedAt: poPiAgreements.updatedAt,
      })
      .from(poPiAgreements)
      .innerJoin(projects, eq(projects.id, poPiAgreements.projectId))
      .leftJoin(sourcingProjects, eq(sourcingProjects.id, projects.id))
      .leftJoin(assemblyProjects, eq(assemblyProjects.id, projects.id))
      .leftJoin(fabProjects, eq(fabProjects.id, projects.id))
      .leftJoin(boxbuildProjects, eq(boxbuildProjects.id, projects.id))
      .innerJoin(customerOrg, eq(customerOrg.id, poPiAgreements.customerOrgId))
      .innerJoin(vendorOrg, eq(vendorOrg.id, poPiAgreements.vendorOrgId))
      .where(scope)
      .orderBy(dir(poPiAgreements.updatedAt), dir(poPiAgreements.id))
      .limit(opts.limit)
      .offset(opts.offset),
    db.orm
      .select({ total: sql<number>`count(*)::int` })
      .from(poPiAgreements)
      .innerJoin(projects, eq(projects.id, poPiAgreements.projectId))
      .leftJoin(sourcingProjects, eq(sourcingProjects.id, projects.id))
      .leftJoin(assemblyProjects, eq(assemblyProjects.id, projects.id))
      .leftJoin(fabProjects, eq(fabProjects.id, projects.id))
      .leftJoin(boxbuildProjects, eq(boxbuildProjects.id, projects.id))
      .where(scope),
  ]);
  return { rows: rows as PoPiListRow[], total };
};

export type PoPiRepository = ReturnType<typeof createPoPiRepository>;
