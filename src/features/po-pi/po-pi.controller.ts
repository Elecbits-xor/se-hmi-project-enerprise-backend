import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createAssemblyQuotesRepository } from '../assembly/assembly.quotes.repository.js';
import { createFabQuoteRepository } from '../fab/fab.quote.repository.js';
import { createProjectsRepository } from '../projects/projects.repository.js';
import { createRfqRepository } from '../rfq/rfq.repository.js';
import { createRfqService } from '../rfq/rfq.service.js';
import { createPoPiRepository } from './po-pi.repository.js';
import type { PiResponseInput, PoPiListQuery, PoResponseInput } from './po-pi.schema.js';
import { createPoPiService } from './po-pi.service.js';

/** Composition root: wire the PO/PI service with all its request-scoped repositories + the RFQ
 *  gate (for the vendor side). */
const service = (req: Request) =>
  createPoPiService({
    repo: createPoPiRepository(req.db),
    projects: createProjectsRepository(req.db),
    fabQuotes: createFabQuoteRepository(req.db),
    assemblyQuotes: createAssemblyQuotesRepository(req.db),
    rfq: createRfqService({ repo: createRfqRepository(req.db) }),
  });

/** The project id from the path, validated. */
const projectIdOf = (req: Request): string => {
  const { projectId } = req.params;
  if (!isUuid(projectId)) throw createError(400, 'Invalid project id');
  return projectId;
};

/**
 * HTTP layer for the PO→PI handshake. The chain has authenticated the caller and loaded their
 * membership (customer-face on the customer tree, vendor-face on the vendor tree); handlers read
 * the resolved context and delegate.
 */
export const poPiController = {
  // --- Customer ---
  issuePo: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const projectId = projectIdOf(req);
    const result = await service(req).issuePo(
      { orgId: req.membership.orgId, membershipId: req.membership.membershipId },
      projectId,
    );
    req.log.info(
      { orgId: req.membership.orgId, projectId, agreementId: result.id },
      'po issued',
    );
    res.status(201).json(result);
  },

  getForCustomer: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    res.json(await service(req).getForCustomer(req.membership.orgId, projectIdOf(req)));
  },

  respondToPi: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const data: PiResponseInput = req.body;
    res.json(
      await service(req).respondToPi(
        { orgId: req.membership.orgId, membershipId: req.membership.membershipId },
        projectIdOf(req),
        data,
      ),
    );
  },

  listForCustomer: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const query: PoPiListQuery = res.locals.query;
    res.json(await service(req).listForCustomer(req.membership.orgId, query));
  },

  // --- Vendor ---
  getForVendor: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    res.json(await service(req).getForVendor(req.membership.orgId, projectIdOf(req)));
  },

  respondToPo: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const data: PoResponseInput = req.body;
    res.json(
      await service(req).respondToPo(
        { vendorOrgId: req.membership.orgId, membershipId: req.membership.membershipId },
        projectIdOf(req),
        data,
      ),
    );
  },

  issuePi: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const projectId = projectIdOf(req);
    const result = await service(req).issuePi(
      { vendorOrgId: req.membership.orgId, membershipId: req.membership.membershipId },
      projectId,
    );
    req.log.info(
      { vendorOrgId: req.membership.orgId, projectId, agreementId: result.id },
      'pi issued',
    );
    res.status(201).json(result);
  },

  listForVendor: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const query: PoPiListQuery = res.locals.query;
    res.json(await service(req).listForVendor(req.membership.orgId, query));
  },
};
