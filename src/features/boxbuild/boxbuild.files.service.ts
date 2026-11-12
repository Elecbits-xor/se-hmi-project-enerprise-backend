import createError from 'http-errors';
import type { Logger } from 'pino';
import { isBoxBuildRequirementsSubmitted } from '../../shared/constants/constants.js';
import type { RfqService } from '../rfq/rfq.service.js';
import { BOXBUILD_SECTIONS } from './boxbuild-sections/index.js';
import { referencedDocumentIds } from './boxbuild-sections/common.schema.js';
import {
  toBoxBuildProjectFile,
  toBoxBuildRequirementFile,
  toBoxBuildRequirementFilePlacement,
} from './boxbuild.files.dto.js';
import type { BoxBuildFilesRepository } from './boxbuild.files.repository.js';
import type {
  BoxBuildProjectFile,
  BoxBuildRequirementFile,
  BoxBuildRequirementFileList,
  BoxBuildRequirementFilePlacement,
} from './boxbuild.files.schema.js';
import type { BoxBuildQuotesRepository } from './boxbuild.quotes.repository.js';
import type { BoxBuildRepository } from './boxbuild.repository.js';

/** The form's own order for a listed file: its first placement's section, then board, then name. */
const byFirstPlacement = (
  a: BoxBuildRequirementFile,
  b: BoxBuildRequirementFile,
): number => {
  const left = a.placements[0];
  const right = b.placements[0];
  return (
    BOXBUILD_SECTIONS.indexOf(left.section) - BOXBUILD_SECTIONS.indexOf(right.section) ||
    (left.boardIndex ?? 0) - (right.boardIndex ?? 0) ||
    a.filename.localeCompare(b.filename) ||
    a.documentId.localeCompare(b.documentId)
  );
};

/**
 * Box build requirement files, vendor side. Functions + DI.
 *
 * A vendor pricing a box build has to open the files the customer attached — the Gerbers,
 * the enclosure STEP, the BOMs. Access follows the RFQ share through
 * `rfq.resolveInvitedVendor`, the same gate as quoting, rather than the documents feature's
 * generic project gate: that one reads only `rfq_recipients` and so still admits a vendor
 * whose relationship has been revoked, and the customer's design files are exactly what a
 * severed relationship must stop reaching.
 *
 * No per-vendor share rows are written. The customer's self-share places a file on the
 * project, the RFQ share decides who may open what is placed there, and so adding or
 * revoking a vendor needs no fan-out to keep in step.
 */
export const createBoxBuildFilesService = (deps: {
  repo: BoxBuildFilesRepository;
  projects: Pick<BoxBuildQuotesRepository, 'findProject'>;
  // The sections as one vendor reads them: the rule that decides which copy a vendor sees lives
  // there, and the list must name exactly what the review and the single-file read show.
  sections: Pick<BoxBuildRepository, 'listEffectiveSections'>;
  rfq: Pick<RfqService, 'resolveInvitedVendor'>;
  // Signs a link to the object, to be saved under `filename` rather than opened.
  presign: (key: string, filename: string) => Promise<string>;
  log: Logger;
}) => {
  const { repo, projects, sections, rfq, presign, log } = deps;

  /**
   * The gate both reads share. 404 for a project not shared with the vendor, and 403 once the
   * relationship is revoked (the RFQ gate). 409 until the customer has submitted the
   * requirements: a draft form's attachments are still being swapped, and quoting is closed
   * until then too.
   */
  const resolveSubmittedProject = async (ctx: {
    vendorOrgId: string;
    projectId: string;
  }) => {
    const customerOrgId = await rfq.resolveInvitedVendor(ctx.projectId, ctx.vendorOrgId);
    const project = await projects.findProject(customerOrgId, ctx.projectId);
    if (!project) throw createError(404, 'Box build project not found');

    if (!isBoxBuildRequirementsSubmitted(project.phase)) {
      throw createError(
        409,
        'The customer has not submitted the requirements for this project yet',
        { code: 'BOXBUILD_REQUIREMENTS_NOT_SUBMITTED' },
      );
    }
    return { customerOrgId, projectId: project.id };
  };

  /**
   * Every requirement file this vendor can open, with the sections that name it.
   *
   * Exactly the files `getRequirementFileAsVendor` would serve: the ids come from the saved
   * sections as THIS vendor reads them (its own copy where it has one), and the repository keeps
   * only those the customer owns and has placed on the project. Same gate, same refusals.
   */
  const listRequirementFilesAsVendor = async (ctx: {
    vendorOrgId: string;
    projectId: string;
  }): Promise<BoxBuildRequirementFileList> => {
    const { customerOrgId, projectId } = await resolveSubmittedProject(ctx);

    // Rows arrive in the form's order, so each file's placements are in that order too.
    const placements = new Map<string, BoxBuildRequirementFilePlacement[]>();
    for (const row of await sections.listEffectiveSections(
      customerOrgId,
      projectId,
      ctx.vendorOrgId,
    )) {
      for (const documentId of referencedDocumentIds(row.data)) {
        const list = placements.get(documentId) ?? [];
        list.push(toBoxBuildRequirementFilePlacement(row));
        placements.set(documentId, list);
      }
    }

    const rows = await repo.listRequirementFiles(customerOrgId, projectId, [
      ...placements.keys(),
    ]);
    const files = rows
      .map((row) => toBoxBuildRequirementFile(row, placements.get(row.id) ?? []))
      .sort(byFirstPlacement);

    log.info(
      { projectId, vendorOrgId: ctx.vendorOrgId, count: files.length },
      'box build requirement files listed for vendor',
    );

    return { files };
  };

  /**
   * One requirement file with a short-lived download link, behind the same gate as the list.
   * 404 (`BOXBUILD_FILE_NOT_FOUND`) for any file that is not the customer's, not placed on this
   * project, or no longer named by a section — without saying which.
   */
  const getRequirementFileAsVendor = async (ctx: {
    vendorOrgId: string;
    projectId: string;
    documentId: string;
  }): Promise<BoxBuildProjectFile> => {
    const project = await resolveSubmittedProject(ctx);
    const file = await repo.findRequirementFile(
      project.customerOrgId,
      project.projectId,
      ctx.documentId,
      ctx.vendorOrgId,
    );
    if (!file) {
      throw createError(404, 'File not found on this project', {
        code: 'BOXBUILD_FILE_NOT_FOUND',
      });
    }

    const downloadUrl = await presign(file.filekey, file.filename);

    // A counterparty opening the customer's design files is worth a line of its own.
    log.info(
      { projectId: project.projectId, vendorOrgId: ctx.vendorOrgId, documentId: file.id },
      'box build requirement file opened by vendor',
    );

    return toBoxBuildProjectFile(file, project.projectId, downloadUrl);
  };

  return { listRequirementFilesAsVendor, getRequirementFileAsVendor };
};

export type BoxBuildFilesService = ReturnType<typeof createBoxBuildFilesService>;
