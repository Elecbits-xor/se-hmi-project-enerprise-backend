import { extname } from 'node:path';
import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createRfqRepository } from '../rfq/rfq.repository.js';
import { createRfqService } from '../rfq/rfq.service.js';
import { clientQuoteImportRunner } from './boxbuild.clientQuote.import.runner.js';
import { createBoxBuildClientQuoteRepository } from './boxbuild.clientQuote.repository.js';
import type {
  ClientQuoteRevisionInput,
  SaveClientQuoteFeedbackInput,
  SaveClientQuoteInput,
} from './boxbuild.clientQuote.schema.js';
import {
  createBoxBuildClientQuoteService,
  type ClientQuoteActor,
} from './boxbuild.clientQuote.service.js';
import { createBoxBuildQuotesRepository } from './boxbuild.quotes.repository.js';

/** Composition root: the client quote service with request-scoped repositories, and the RFQ gate
 *  the vendor side shares with the quote routes. */
const service = (req: Request) =>
  createBoxBuildClientQuoteService({
    db: req.db,
    repo: createBoxBuildClientQuoteRepository(req.db),
    projects: createBoxBuildQuotesRepository(req.db),
    rfq: createRfqService({ repo: createRfqRepository(req.db) }),
    imports: clientQuoteImportRunner,
    log: req.log,
  });

const projectIdOf = (req: Request): string => {
  const { projectId } = req.params;
  if (!isUuid(projectId)) throw createError(400, 'Invalid project id');
  return projectId;
};

/** The caller and the project from the path. The org is the caller's own vendor org — the
 *  customer org is derived from the project through the RFQ share, never taken from the request. */
const actorOf = (req: Request): ClientQuoteActor => {
  if (!req.membership) throw createError(403, 'No vendor membership');
  return {
    vendorOrgId: req.membership.orgId,
    projectId: projectIdOf(req),
    membershipId: req.membership.membershipId,
  };
};

/**
 * HTTP layer for box build client quotes: the vendor's working copy, its import, approval and
 * publication, mounted at /vendor/orgs/:orgId/boxbuild, and the customer's read of what was
 * published and its feedback on it, mounted at /customer/orgs/:orgId/boxbuild. loadMembership
 * resolved the org from the path on both.
 */
export const boxbuildClientQuoteController = {
  getQuote: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).getForVendor(actorOf(req)));
  },

  /** 201 when the save created the quote, 200 when it replaced the working copy. */
  saveQuote: async (req: Request, res: Response): Promise<void> => {
    const actor = actorOf(req);
    const data: SaveClientQuoteInput = req.body;
    const { created, quote } = await service(req).saveForVendor(actor, data);
    res.status(created ? 201 : 200).json(quote);
  },

  /**
   * The workbook arrives as the multipart file `file` (receiveFile), so it is checked here rather
   * than by `validateBody`, which would run before the multipart stream is parsed. Its contents
   * are the importer's to judge; only the type is refused here.
   */
  importQuote: async (req: Request, res: Response): Promise<void> => {
    const actor = actorOf(req);
    const { file } = req;
    if (!file) throw createError(400, 'Attach the workbook as the multipart file "file"');
    if (extname(file.originalname).toLowerCase() !== '.xlsx') {
      throw createError(400, 'Only an Excel workbook (.xlsx) can be imported');
    }
    res.json(
      await service(req).importForVendor(actor, {
        fileName: file.originalname,
        buffer: file.buffer,
      }),
    );
  },

  approveQuote: async (req: Request, res: Response): Promise<void> => {
    const actor = actorOf(req);
    const data: ClientQuoteRevisionInput = req.body;
    res.json(await service(req).approveForVendor(actor, data));
  },

  /** Owners only — enforced on the route, as forwarding a quote is. */
  publishQuote: async (req: Request, res: Response): Promise<void> => {
    const actor = actorOf(req);
    const data: ClientQuoteRevisionInput = req.body;
    res.json(await service(req).publishForVendor(actor, data));
  },

  /** Owners only — enforced on the route. */
  withdrawQuote: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).withdrawForVendor(actorOf(req)));
  },

  deleteQuote: async (req: Request, res: Response): Promise<void> => {
    await service(req).deleteForVendor(actorOf(req));
    res.status(204).end();
  },

  /** Customer: save the caller org's feedback on one vendor's published quote. The org and the
   *  member are the caller's own; the quote must be published on the org's project. */
  saveFeedbackForCustomer: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const { quoteId } = req.params;
    if (!isUuid(quoteId)) throw createError(400, 'Invalid client quote id');
    const data: SaveClientQuoteFeedbackInput = req.body;
    res.json(
      await service(req).saveFeedbackForCustomer(
        {
          customerOrgId: req.membership.orgId,
          projectId: projectIdOf(req),
          quoteId,
          membershipId: req.membership.membershipId,
        },
        data,
      ),
    );
  },

  /** Customer: one revision from a published quote's history, by the number the customer
   *  counts it by. Scoped as the list is. */
  getPublishedRevisionForCustomer: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const { quoteId, revisionNo } = req.params;
    if (!isUuid(quoteId)) throw createError(400, 'Invalid client quote id');
    // A positive integer that fits the column, so a bad path is a 400 and never a DB error.
    if (!/^[1-9][0-9]{0,8}$/.test(revisionNo ?? '')) {
      throw createError(400, 'Invalid revision number');
    }
    res.json(
      await service(req).getPublishedRevisionForCustomer({
        customerOrgId: req.membership.orgId,
        projectId: projectIdOf(req),
        quoteId,
        revisionNo: Number(revisionNo),
      }),
    );
  },

  /** Customer: the quotes vendors have published on the caller's project. Any member with quote
   *  access may read. */
  listPublishedForCustomer: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    res.json(
      await service(req).listPublishedForCustomer({
        customerOrgId: req.membership.orgId,
        projectId: projectIdOf(req),
      }),
    );
  },
};
