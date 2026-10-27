import createError from 'http-errors';
import { logger } from '../../config/logger.js';
import type { PoPiRepository } from '../po-pi/po-pi.repository.js';
import type { ProjectCopyService } from '../project-copy/project-copy.service.js';
import { toProject } from './sourcing.dto.js';
import type { QuoteRepository } from './sourcing.quote.repository.js';
import type { SourcingRepository } from './sourcing.repository.js';
import type {
  CreateProjectInput,
  SetSelectionsInput,
  UpdateProjectInput,
} from './sourcing.schema.js';
import type {
  OwnProject,
  Project,
  SelectionsResult,
  VendorTotals,
} from './sourcing.types.js';

/**
 * Component-sourcing business logic. Factory function + DI (no classes). Row ->
 * response mapping lives in the DTO module; this file is only rules + orchestration.
 */
import type { ProjectReferenceService } from '../project-references/index.js';
export const createSourcingService = (deps: {
  repo: SourcingRepository;
  quotes: QuoteRepository;
  poPi: Pick<PoPiRepository, 'findActiveVendorOrgIds'>;
  /** Only the auto-copy is used here: a project the platform vendor receives is copied as it
   *  is created, so it can be bought out without introducing the customer (note 38). */
  projectCopy: Pick<ProjectCopyService, 'autoCopyForPlatformVendor'>;
  /** The optional "link this to one of my projects" field on create (docs/43 §8). Only the
   *  two calls the create path needs — it neither lists nor removes. */
  references: Pick<ProjectReferenceService, 'assertTargetOwned' | 'addReference'>;
}) => {
  const { repo, quotes, poPi, projectCopy, references } = deps;

  // The customer block every project response carries. A project row that exists always has
  // one, so a miss means the row was deleted between the two reads.
  const customerOf = async (projectId: string) => {
    const customer = await repo.findCustomer(projectId);
    if (!customer) throw createError(404, 'Project not found');
    return customer;
  };

  /** Create a project for the caller's org and link it to the given BOMs. */
  const createProject = async (
    input: CreateProjectInput,
    // Null for a project the admin console creates for a customer: it records no creator.
    ctx: { orgId: string; membershipId: string | null },
  ): Promise<Project> => {
    const { bomFileIds, referencedProjectId, ...project } = input;

    /*
     * Checked BEFORE anything is written. Naming a project you do not own is the only realistic
     * way this part fails, and catching it here means the caller gets a 404 rather than a
     * project they did not ask for carrying no link (docs/43 §8).
     */
    if (referencedProjectId) {
      await references.assertTargetOwned({ orgId: ctx.orgId }, referencedProjectId);
    }

    const row = await repo.createWithBoms(
      {
        orgId: ctx.orgId,
        createdByMembershipId: ctx.membershipId,
        name: project.name,
        // Passed explicitly, and it MUST be: the column has a default of `electrical`, so omitting
        // it here would store a mechanical BOM as an electrical one with nothing to show for it —
        // and the compiler could not object, because a defaulted column is optional on insert.
        bomType: project.bomType,
        /*
         * Forced to 1 on anything but an electrical BOM, whatever the client sent.
         *
         * `boards_count` is a MULTIPLIER (`quantity * boardsCount` is the order qty), so 1 is its
         * identity: 5 bottles of adhesive stay 5. Not null — the column is NOT NULL and four call
         * sites already read it as a number — and emphatically not 0, which would zero the
         * ordered quantity of every line in the project.
         */
        boardsCount: project.bomType === 'electrical' ? (project.boardsCount ?? 1) : 1,
        description: project.description,
        preferredPaymentTerms: project.preferredPaymentTerms,
        certification: project.certification,
        production: project.production,
        alternate: project.alternate,
      },
      bomFileIds,
    );
    // createWithBoms rolls back unless every id was claimed, so these are exactly the files just
    // attached — read back for their names and sizes.
    const created = toProject(
      row,
      await repo.findBomFiles(ctx.orgId, row.id),
      await customerOf(row.id),
    );

    /*
     * The optional link, now that the project it hangs off exists.
     *
     * Not inside the creating transaction — `createWithBoms` opens and closes its own, and there
     * is no service-level one to join without reshaping this service's dependencies. Having
     * validated the target above, the only thing left that can fail here is the database itself.
     *
     * Deliberately NOT swallowed, unlike the auto-copy below. That is a convenience the system
     * decided to attempt; this is something the caller explicitly asked for in their payload, so
     * failing quietly would hand them a project and silently drop half of their request. The
     * project is committed either way, so a retry shows it already exists and the link can be
     * made by hand.
     */
    if (referencedProjectId) {
      await references.addReference(
        { orgId: ctx.orgId, membershipId: ctx.membershipId ?? undefined },
        { projectId: created.id, referencedProjectId },
      );
    }

    /*
     * The platform vendor is a recipient of every project from the moment it is created, and a
     * project it receives gets copied so it can buy the parts out without introducing its own
     * vendors to the customer (note 38). Doing it here makes that automatic.
     *
     * AFTER the creating transaction, never inside it: copying the BOM files is a call to S3,
     * and an external service must not decide how long we hold a pooled connection
     * (note 38 §3.10).
     *
     * ⚠️ A failure here is logged and swallowed. The project is committed and the customer can
     * use it; refusing the response because a background copy failed would turn a convenience
     * into an outage. The copy endpoint doubles as the retry — which is most of why it is kept
     * now that copying is automatic.
     */
    try {
      const copy = await projectCopy.autoCopyForPlatformVendor({
        projectId: created.id,
        customerOrgId: ctx.orgId,
        type: 'component_sourcing',
      });
      if (copy) {
        logger.info(
          {
            projectId: created.id,
            copyProjectId: copy.copyProjectId,
            linkId: copy.linkId,
          },
          'project copied for the platform vendor on creation',
        );
      }
    } catch (error) {
      logger.error(
        { err: error, projectId: created.id, orgId: ctx.orgId },
        'auto-copy failed; the project is fine and the copy can be made by hand',
      );
    }

    return created;
  };

  /** Fetch a single project the caller's org owns, with its attached BOM file ids. */
  const getProject = async (orgId: string, id: string): Promise<Project> => {
    const row = await repo.findById(orgId, id);
    if (!row) throw createError(404, 'Project not found');
    const bomFiles = await repo.findBomFiles(orgId, id);
    return toProject(row, bomFiles, await customerOf(row.id));
  };

  /**
   * The project as its OWNER reads it: `getProject` plus where it was copied from. Only the
   * customer tree's GET calls this — the vendor RFQ view reuses `getProject`, and must never
   * learn a copy's end customer.
   */
  const getOwnProject = async (orgId: string, id: string): Promise<OwnProject> => ({
    ...(await getProject(orgId, id)),
    origin: await repo.findOrigin(id, orgId),
  });

  /**
   * Accept (or clear) vendors' forwarded quotes across a project's BOM lines.
   *
   * This is a commercial act, not a display preference: it is what a PO is raised against and what
   * checkout charges. So it can only ever name a quote a vendor actually FORWARDED — the
   * repository resolves each offer to an existing `bom_quote_org_selections` row and refuses if
   * there is none, rather than creating one (docs/23 §7).
   *
   * Every line applies in one transaction. A partly-applied accept can leave a project sourced
   * from two vendors, and v1 has one PO, one order and one checkout per project — there is no
   * state to represent the half-way point.
   */
  const setSelections = async (
    orgId: string,
    projectId: string,
    input: SetSelectionsInput,
  ): Promise<SelectionsResult> => {
    // A cross-org project id is a 404, not a 403 — the caller learns nothing about it.
    if (!(await repo.findById(orgId, projectId))) {
      throw createError(404, 'Project not found');
    }

    // Once a vendor's PO is live their basket is committed, so no line may move into or out of
    // it. Scoped to that VENDOR, not the project: a PO with vendor A must not freeze the
    // customer's ability to source the rest of the BOM from vendor B (docs/23 §10).
    //
    // Locked lines are reported in `skipped`, not thrown — 95 lines applying while 5 report is a
    // better answer than refusing all 100.
    const lockedVendorOrgIds = await poPi.findActiveVendorOrgIds(projectId);

    // Lines that could not be applied are REPORTED, not thrown: rejecting a 100-line accept
    // because one vendor withdrew one line mid-flight would make the grid unusable.
    return quotes.applyAcceptances({
      orgId,
      projectId,
      selections: input.selections,
      lockedVendorOrgIds,
    });
  };

  /**
   * What each vendor's accepted lines come to. Read before raising POs: a project sourced from
   * three vendors needs three POs, and this is what each will carry.
   *
   * Rows arrive per (vendor, currency); they are folded into one entry per vendor here so the
   * response has one row per PO the customer will raise.
   */
  const getVendorTotals = async (
    orgId: string,
    projectId: string,
  ): Promise<VendorTotals> => {
    if (!(await repo.findById(orgId, projectId))) {
      throw createError(404, 'Project not found');
    }
    const rows = await quotes.listAcceptedVendorTotals(orgId, projectId);

    const byVendor = new Map<string, VendorTotals['vendors'][number]>();
    for (const row of rows) {
      const entry = byVendor.get(row.vendorOrgId) ?? {
        vendorOrg: { id: row.vendorOrgId, name: row.vendorName },
        lineCount: 0,
        totals: [],
      };
      entry.lineCount += row.lineCount;
      entry.totals.push({
        currency: row.currency,
        subtotal: row.subtotal,
        taxAmount: row.taxAmount,
        total: row.total,
      });
      byVendor.set(row.vendorOrgId, entry);
    }
    return { projectId, vendors: [...byVendor.values()] };
  };

  /**
   * The two conditions every edit to an unsent project has to meet. Shared rather than restated
   * per endpoint, because a guard that is written twice is a guard that will eventually differ.
   *
   */
  const assertEditable = async (orgId: string, projectId: string): Promise<void> => {
    /*
     * ROLLOUT GATE — the platform vendor only, for now.
     *
     * These endpoints are written as general customer capabilities and there is nothing
     * platform-specific below; they are gated because Elecbits is the first user of them
     * (reshaping a project it copied from a customer before sending it on) and the behaviour
     * wants proving on one tenant first.
     *
     * Deleting this block is the whole of opening them to every customer.
     */
    const elecbitsOrgId = await repo.findElecbitsOrgId();
    if (!elecbitsOrgId || elecbitsOrgId !== orgId) {
      throw createError(403, 'Editing a project is not enabled for this organization', {
        code: 'PROJECT_UPDATE_NOT_ENABLED',
      });
    }

    // A cross-org project id is a 404, not a 403 — the caller learns nothing about it.
    if (!(await repo.findById(orgId, projectId))) {
      throw createError(404, 'Project not found');
    }

    /*
     * Shared means frozen.
     *
     * A vendor quotes against a specific BOM at specific quantities, and `bom_quote_offers`
     * freezes its pricing against the real order quantity — so a line that moves afterwards
     * leaves a price describing a different order, and an accepted selection is worse still,
     * because that is what a PO is raised against.
     *
     * The stamp, not the recipient list: every project has the platform vendor as a recipient
     * from the moment it is created, and that is a default rather than a decision the customer
     * has made. `projects.shared_at` is written by the share action alone and never cleared, so
     * removing recipients cannot reopen the lock.
     */
    const sharedAt = await repo.findSharedAt(orgId, projectId);
    if (sharedAt) {
      throw createError(409, 'This project has been shared and can no longer be edited', {
        code: 'PROJECT_SHARED',
        details: { sharedAt: sharedAt.toISOString() },
      });
    }
  };

  /**
   * Reshape a project before it is sent out: rename it, restrike quantities, drop lines.
   *
   * Everything in one call and one transaction — that is how the edit is actually made, and the
   * gap between two halves of it is a gap the project could be shared in.
   *
   * That includes the BOMs. `bomFileIds` claims files already uploaded and turns their rows
   * into line items; removal is the ordinary upload delete, which takes a file's line items
   * with it because `documents -> bom_files -> bom_line_items` cascade. Between them these
   * cover replacing a BOM, adding a second, and buying more than the original listed.
   *
   * ⚠️ A BOM must have its `updated_bom` written first — the frontend-normalised parse. Lines
   * are read from there, not from the raw extraction, so attaching too early succeeds and
   * attaches a file with no lines. New lines are enqueued for enrichment exactly as creation
   * enqueues them, or the same file on the same project would be priced or not depending on
   * which door it came through.
   */
  const updateProject = async (
    orgId: string,
    projectId: string,
    input: UpdateProjectInput,
    membershipId: string | null,
  ): Promise<Project> => {
    await assertEditable(orgId, projectId);
    await repo.applyUpdate({ ...input, orgId, projectId, membershipId });
    // Read back rather than patch the row we already had: the response is then the same
    // document `GET /projects/:id` returns, and cannot drift from it.
    return getProject(orgId, projectId);
  };

  return {
    createProject,
    getProject,
    getOwnProject,
    updateProject,
    setSelections,
    getVendorTotals,
  };
};

export type SourcingService = ReturnType<typeof createSourcingService>;
