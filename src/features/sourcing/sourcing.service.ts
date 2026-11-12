import createError from 'http-errors';
import { logger } from '../../config/logger.js';
import { bomRowIssues } from '../bom/bom.schema.js';
import { mergeDuplicateMpns } from '../bom/bom.service.js';
import type { PoPiRepository } from '../po-pi/po-pi.repository.js';
import type { ProjectCopyService } from '../project-copy/project-copy.service.js';
import { toProject } from './sourcing.dto.js';
import type { QuoteRepository } from './sourcing.quote.repository.js';
import type { SourcingRepository } from './sourcing.repository.js';
import type {
  CreateProjectInput,
  EditBomInput,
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
export const createSourcingService = (deps: {
  repo: SourcingRepository;
  quotes: QuoteRepository;
  poPi: Pick<PoPiRepository, 'findActiveVendorOrgIds'>;
  /** Only the auto-copy is used here: a project the platform vendor receives is copied as it
   *  is created, so it can be bought out without introducing the customer (note 38). */
  projectCopy: Pick<ProjectCopyService, 'autoCopyForPlatformVendor'>;
}) => {
  const { repo, quotes, poPi, projectCopy } = deps;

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
    const { bomFileIds, ...project } = input;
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
    // `membershipId` is unused here; it is the acting customer the accept notification names.
    { orgId }: { orgId: string; membershipId: string },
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
   * Rename a project or rewrite its description, before an ordinary vendor has its RFQ.
   *
   * The platform vendor's projects only. Those are chiefly the copies it makes of what customers
   * send it, which it reshapes before passing them on; a customer's own project is what the
   * platform vendor is already quoting, so it stays as it was sent.
   */
  const updateProject = async (
    orgId: string,
    projectId: string,
    input: UpdateProjectInput,
  ): Promise<OwnProject> => {
    const elecbitsOrgId = await repo.findElecbitsOrgId();
    if (!elecbitsOrgId || elecbitsOrgId !== orgId) {
      throw createError(403, 'Editing a project is not enabled for this organization', {
        code: 'PROJECT_UPDATE_NOT_ENABLED',
      });
    }

    const outcome = await repo.updateDetails({ orgId, projectId, ...input });
    if (outcome === 'not_found') throw createError(404, 'Project not found');
    if (outcome === 'sent_to_vendor') {
      throw createError(
        409,
        'This project has been sent to a vendor and can no longer be edited',
        {
          code: 'PROJECT_SENT_TO_VENDOR',
        },
      );
    }

    // Read back, so the response is the same document `GET /projects/:id` returns.
    return getOwnProject(orgId, projectId);
  };

  /**
   * The BOM edit: save the edited BOM of each file sent, rebuild the project's lines from all of
   * its files, and set its board count — together, so a refusal saves nothing.
   *
   * The same gates as `updateProject`: the platform vendor's projects only, and not once an
   * ordinary vendor has the RFQ. On top of those, not once a PO has been raised with anyone
   * (a distributor included), and only once every line has finished sourcing.
   *
   * Each file's rows are checked by the project's own kind and merged exactly as the per-file
   * save (`PATCH /bom-files/:id`) does, so a BOM saved either way reads the same.
   */
  const editBom = async (
    orgId: string,
    projectId: string,
    input: EditBomInput,
  ): Promise<OwnProject> => {
    const elecbitsOrgId = await repo.findElecbitsOrgId();
    if (!elecbitsOrgId || elecbitsOrgId !== orgId) {
      throw createError(403, 'Editing a project is not enabled for this organization', {
        code: 'PROJECT_UPDATE_NOT_ENABLED',
      });
    }

    const bomType = await repo.findBomType(orgId, projectId);
    if (!bomType) throw createError(404, 'Project not found');

    // Said the way validateBody says a bad body, pathed to the file, row and field.
    const issues = input.files.flatMap((file, fileIndex) =>
      bomRowIssues(file.updatedBom, bomType).map(
        (issue) =>
          `files.${fileIndex}.updatedBom.${issue.path.join('.')}: ${issue.message}`,
      ),
    );
    if (issues.length > 0) throw createError(400, issues.join('; '));

    const outcome = await repo.replaceBom({
      orgId,
      projectId,
      boardsCount: input.boardsCount,
      files: input.files.map((file) => {
        const { merged, mergedSourceRows } = mergeDuplicateMpns(file.updatedBom);
        return { id: file.id, updatedBom: merged, mergedSourceRows };
      }),
    });
    if (outcome === 'not_found') throw createError(404, 'Project not found');
    if (outcome === 'sent_to_vendor') {
      throw createError(
        409,
        'This project has been sent to a vendor and can no longer be edited',
        {
          code: 'PROJECT_SENT_TO_VENDOR',
        },
      );
    }
    if (outcome === 'po_raised') {
      throw createError(
        409,
        'PO/PI has already been raised on this project, so its BOM can no longer be edited',
        {
          code: 'PROJECT_PO_RAISED',
        },
      );
    }
    if (outcome === 'not_sourced') {
      throw createError(
        409,
        'The BOM can only be edited once all its lines have been sourced',
        {
          code: 'PROJECT_LINES_NOT_SOURCED',
        },
      );
    }
    if (outcome === 'file_not_on_project') {
      throw createError(400, 'Every BOM file must belong to this project', {
        code: 'BOM_FILE_NOT_ON_PROJECT',
      });
    }
    if (outcome === 'no_lines') {
      throw createError(400, 'The edited BOM has no line that can be sourced', {
        code: 'PROJECT_BOM_EMPTY',
      });
    }

    // Read back, so the response is the same document `GET /projects/:id` returns.
    return getOwnProject(orgId, projectId);
  };

  return {
    createProject,
    getProject,
    getOwnProject,
    updateProject,
    editBom,
    setSelections,
    getVendorTotals,
  };
};

export type SourcingService = ReturnType<typeof createSourcingService>;
