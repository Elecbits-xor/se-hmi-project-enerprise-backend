import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createBillingRepository } from '../billing/billing.repository.js';
import { createBoxBuildProductionRepository } from '../boxbuild/boxbuild.production.repository.js';
import { createBoxBuildPhaseReader } from '../boxbuild/boxbuild.production.service.js';
import { poPiEvents } from '../notifications/emitters/po-pi.emitter.js';
import { withNotifications } from '../notifications/withNotifications.js';
import { createOrgTermsRepository } from '../org-terms/index.js';
import { createDocumentKindRepository } from '../document-kind/document-kind.repository.js';
import { createDocumentsRepository } from '../documents/documents.repository.js';
import { createProjectsRepository } from '../projects/projects.repository.js';
import { createRfqRepository } from '../rfq/rfq.repository.js';
import { createRfqService } from '../rfq/rfq.service.js';
import { createPoPiDocumentService } from './po-pi.document.service.js';
import { buildAcceptedQuoteResolvers } from './po-pi.quote-source.js';
import { createPoPiRepository } from './po-pi.repository.js';
import {
  poPiDocumentKindSchema,
  type IssuePiInput,
  type IssuePoInput,
  type PiResponseInput,
  type PoPiListQuery,
  type PoResponseInput,
} from './po-pi.schema.js';
import { createPoPiService } from './po-pi.service.js';

/** Composition root: wire the PO/PI service with its request-scoped repositories, the per-kind
 *  accepted-offer resolvers, the billing repo (buyer snapshot), and the RFQ gate (vendor side). */
const service = (req: Request) => {
  const repo = createPoPiRepository(req.db);
  const acceptedOffer = buildAcceptedQuoteResolvers(req.db);
  return withNotifications(
    createPoPiService({
      repo,
      projects: createProjectsRepository(req.db),
      acceptedOffer,
      billing: createBillingRepository(req.db),
      rfq: createRfqService({ repo: createRfqRepository(req.db) }),
      orgTerms: createOrgTermsRepository(req.db),
      boxbuildPhases: createBoxBuildPhaseReader(
        createBoxBuildProductionRepository(req.db),
      ),
      // Shares the repo and the resolver registry with the service above, so the PDF is rendered
      // from exactly what the detail endpoint would return — not a second read that could differ.
      documents: createPoPiDocumentService({
        repo,
        documents: createDocumentsRepository(req.db),
        documentKinds: createDocumentKindRepository(req.db),
        acceptedOffer,
        log: req.log,
      }),
    }),
    poPiEvents,
  );
};

/** The `:kind` path param — `po` or `pi` — validated. */
const documentKindOf = (req: Request) => {
  const parsed = poPiDocumentKindSchema.safeParse(req.params.kind);
  if (!parsed.success) {
    throw createError(400, 'Document kind must be po or pi', {
      code: 'PO_PI_INVALID_KIND',
    });
  }
  return parsed.data;
};

/** The vendor id from the path, validated — the customer names which agreement it wants. */
const vendorOrgIdOf = (req: Request): string => {
  const { vendorOrgId } = req.params;
  if (!isUuid(vendorOrgId)) throw createError(400, 'Invalid vendor org id');
  return vendorOrgId;
};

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
    const data: IssuePoInput = req.body;
    const result = await service(req).issuePo(
      { orgId: req.membership.orgId, membershipId: req.membership.membershipId },
      projectId,
      data,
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
  /** Ensure-then-presign, customer side. The vendor is named in the path. */
  getDocumentForCustomer: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    res.json(
      await service(req).getDocumentForCustomer(
        { orgId: req.membership.orgId, membershipId: req.membership.membershipId },
        projectIdOf(req),
        vendorOrgIdOf(req),
        documentKindOf(req),
      ),
    );
  },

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
    const data: IssuePiInput = req.body;
    const result = await service(req).issuePi(
      { vendorOrgId: req.membership.orgId, membershipId: req.membership.membershipId },
      projectId,
      data,
    );
    req.log.info(
      { vendorOrgId: req.membership.orgId, projectId, agreementId: result.id },
      'pi issued',
    );
    res.status(201).json(result);
  },

  /** The same ensure-then-presign on the vendor mount; the caller IS the vendor. */
  getDocumentForVendor: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    res.json(
      await service(req).getDocumentForVendor(
        { vendorOrgId: req.membership.orgId, membershipId: req.membership.membershipId },
        projectIdOf(req),
        documentKindOf(req),
      ),
    );
  },

  listForVendor: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const query: PoPiListQuery = res.locals.query;
    res.json(await service(req).listForVendor(req.membership.orgId, query));
  },
};
