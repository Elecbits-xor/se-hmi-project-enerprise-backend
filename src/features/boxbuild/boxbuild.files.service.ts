import createError from 'http-errors';
import type { Logger } from 'pino';
import { isBoxBuildRequirementsSubmitted } from '../../shared/constants/constants.js';
import type { RfqService } from '../rfq/rfq.service.js';
import { toBoxBuildProjectFile } from './boxbuild.files.dto.js';
import type { BoxBuildFilesRepository } from './boxbuild.files.repository.js';
import type { BoxBuildProjectFile } from './boxbuild.files.schema.js';
import type { BoxBuildQuotesRepository } from './boxbuild.quotes.repository.js';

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
  rfq: Pick<RfqService, 'resolveInvitedVendor'>;
  // Signs a link to the object, to be saved under `filename` rather than opened.
  presign: (key: string, filename: string) => Promise<string>;
  log: Logger;
}) => {
  const { repo, projects, rfq, presign, log } = deps;

  /**
   * One requirement file with a short-lived download link.
   *
   * 404 for a project not shared with the vendor, and 403 once the relationship is revoked
   * (the RFQ gate). 409 until the customer has submitted the requirements: a draft form's
   * attachments are still being swapped, and quoting is closed until then too. 404
   * (`BOXBUILD_FILE_NOT_FOUND`) for any file that is not the customer's, not placed on this
   * project, or no longer named by a section — without saying which.
   */
  const getRequirementFileAsVendor = async (ctx: {
    vendorOrgId: string;
    projectId: string;
    documentId: string;
  }): Promise<BoxBuildProjectFile> => {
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

    const file = await repo.findRequirementFile(
      customerOrgId,
      project.id,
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
      { projectId: project.id, vendorOrgId: ctx.vendorOrgId, documentId: file.id },
      'box build requirement file opened by vendor',
    );

    return toBoxBuildProjectFile(file, project.id, downloadUrl);
  };

  return { getRequirementFileAsVendor };
};

export type BoxBuildFilesService = ReturnType<typeof createBoxBuildFilesService>;
