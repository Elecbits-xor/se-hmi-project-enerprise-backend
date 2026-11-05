import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { assemblyEvents } from '../notifications/emitters/assembly.emitter.js';
import { withNotifications } from '../notifications/withNotifications.js';
import { createPackagingRepository } from '../packaging/packaging.repository.js';
import { createPoPiRepository } from '../po-pi/po-pi.repository.js';
import { createProjectCopyRepository } from '../project-copy/project-copy.repository.js';
import { createProjectCopyService } from '../project-copy/project-copy.service.js';
import { createRfqRepository } from '../rfq/rfq.repository.js';
import { createRfqService } from '../rfq/rfq.service.js';
import { createUomRepository } from '../uom/uom.repository.js';
import { createAssemblyQuotesRepository } from './assembly.quotes.repository.js';
import { createAssemblyQuotesService } from './assembly.quotes.service.js';
import { createAssemblyRepository } from './assembly.repository.js';
import type { CreateAssemblyProjectInput } from './assembly.schema.js';
import { createAssemblyService } from './assembly.service.js';

/**
 * Composition root: build the assembly service with request-scoped repositories. Sourcing takes
 * `req.log` so the automatic copy and its S3 calls are traceable to the create that caused them;
 * quotes stores GHP's instant price on that copy. Both share one RFQ service.
 */
const service = (req: Request) => {
  const rfq = createRfqService({ repo: createRfqRepository(req.db) });
  return createAssemblyService({
    repo: createAssemblyRepository(req.db),
    sourcing: createProjectCopyService({
      repo: createProjectCopyRepository(req.db),
      rfq,
      log: req.log,
    }),
    quotes: createAssemblyQuotesService({
      repo: createAssemblyQuotesRepository(req.db),
      log: req.log,
      rfq,
      poPi: createPoPiRepository(req.db),
      uoms: createUomRepository(req.db),
      packagings: createPackagingRepository(req.db),
    }),
    // The same repository the quotes service uses, read-only, for the detail's
    // acceptance field — which is what keeps Send RFQ off the quotes list.
    quoteSheets: createAssemblyQuotesRepository(req.db),
  });
};

/** The service for the customer's own routes. The platform create shares `createProject`, so
 *  only the customer handlers take the wrapped service — god-mode creates stay silent. */
const customerService = (req: Request) => withNotifications(service(req), assemblyEvents);

/**
 * HTTP layer for assembly projects. The route chain has already authenticated the
 * caller, loaded their membership, and validated the body — so here we read the
 * resolved context and delegate.
 */
export const assemblyController = {
  createProject: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const data: CreateAssemblyProjectInput = req.body;
    const project = await customerService(req).createProject(data, {
      orgId: req.membership.orgId,
      membershipId: req.membership.membershipId,
    });

    res.status(201).json(project);
  },

  /**
   * Platform (god-mode) variant: create an assembly project FOR the customer org named in the
   * path. The route confirmed the caller is platform staff and that the org exists
   * (loadTargetOrg); the project is owned by that customer org but attributed to the acting
   * admin's membership for provenance. Reuses the same createProject as the customer.
   */
  createProjectForOrg: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No platform membership');

    const { orgId } = req.params;
    const data: CreateAssemblyProjectInput = req.body;
    const project = await service(req).createProject(data, {
      orgId,
      membershipId: req.membership.membershipId,
    });

    res.status(201).json(project);
  },

  getProject: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { id } = req.params;
    if (!isUuid(id)) throw createError(400, 'Invalid project id');

    res.json(await service(req).getOwnProject(req.membership.orgId, id));
  },
};
