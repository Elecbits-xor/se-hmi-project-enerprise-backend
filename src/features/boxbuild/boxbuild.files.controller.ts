import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { attachmentDisposition, presignGetUrl } from '../../shared/s3.js';
import { createRfqRepository } from '../rfq/rfq.repository.js';
import { createRfqService } from '../rfq/rfq.service.js';
import { createBoxBuildFilesRepository } from './boxbuild.files.repository.js';
import { createBoxBuildFilesService } from './boxbuild.files.service.js';
import { createBoxBuildQuotesRepository } from './boxbuild.quotes.repository.js';
import { createBoxBuildRepository } from './boxbuild.repository.js';

/** Composition root: the files repository, the box build project lookup the quotes feature
 *  already has, the sections as a vendor reads them, the RFQ gate, the S3 presigner, and the
 *  request logger. The link is only ever a download button's, so it is signed as an attachment:
 *  unsigned, a PDF opens in the tab. */
const service = (req: Request) =>
  createBoxBuildFilesService({
    repo: createBoxBuildFilesRepository(req.db),
    projects: createBoxBuildQuotesRepository(req.db),
    sections: createBoxBuildRepository(req.db),
    rfq: createRfqService({ repo: createRfqRepository(req.db) }),
    presign: (key, filename) =>
      presignGetUrl(key, undefined, attachmentDisposition(filename)),
    log: req.log,
  });

/** HTTP layer for box build requirement files, vendor side — mounted at
 *  /vendor/orgs/:orgId/boxbuild. The vendor org is the caller's own. */
export const boxbuildFilesController = {
  /** Every requirement file the vendor can open, without links. Any vendor member of the org. */
  listRequirementFilesAsVendor: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No vendor membership');

    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    res.json(
      await service(req).listRequirementFilesAsVendor({
        vendorOrgId: req.membership.orgId,
        projectId,
      }),
    );
  },

  /** One requirement file and a presigned download link. Any vendor member of the org. */
  getRequirementFileAsVendor: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No vendor membership');

    const { projectId, documentId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');
    if (!isUuid(documentId)) throw createError(400, 'Invalid document id');

    res.json(
      await service(req).getRequirementFileAsVendor({
        vendorOrgId: req.membership.orgId,
        projectId,
        documentId,
      }),
    );
  },
};
