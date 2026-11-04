import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { rfqEvents } from '../notifications/emitters/rfq.emitter.js';
import { withNotifications } from '../notifications/withNotifications.js';
import { buildProjectDetailFetchers } from '../projects/projects.detail.js';
import { createProjectCopyRepository } from '../project-copy/project-copy.repository.js';
import { createRfqRepository } from './rfq.repository.js';
import { toSharedProjectDetail } from './rfq.dto.js';
import { createRfqService } from './rfq.service.js';
import type { RfqInboxQuery, SendRfqInput } from './rfq.schema.js';

/** The kind-tagged project detail fetchers, request-scoped — the same seam the projects
 *  feature uses, reused here so the vendor sees exactly what the owner sees. */
const detailFetchers = (req: Request) => buildProjectDetailFetchers(req.db);

/** Composition root: build the RFQ service with a request-scoped repository. Wrapped here, and
 *  only here, so a person's share announces itself while the automatic shares other features
 *  make through their own RFQ service stay silent. */
const service = (req: Request) =>
  withNotifications(createRfqService({ repo: createRfqRepository(req.db) }), rfqEvents);

/** The project id from the path, validated — a non-uuid is a 400, not a Postgres cast error. */
const projectIdOf = (req: Request): string => {
  const { projectId } = req.params;
  if (!isUuid(projectId)) throw createError(400, 'Invalid project id');
  return projectId;
};

/**
 * HTTP layer for RFQ shares (customer side). The chain has authenticated the caller, loaded
 * their membership, and validated the body — so here we read the resolved context and delegate.
 */
export const rfqController = {
  /** Share a project's RFQ with the given vendors. */
  sendRfq: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const projectId = projectIdOf(req);
    const data: SendRfqInput = req.body;

    const result = await service(req).sendRfq(
      { orgId: req.membership.orgId, membershipId: req.membership.membershipId },
      projectId,
      data,
    );

    req.log.info(
      {
        orgId: req.membership.orgId,
        projectId,
        vendorCount: data.vendorOrgIds.length,
      },
      'rfq shared with vendors',
    );

    res.status(201).json(result);
  },

  /** Withdraw the project's RFQ from one vendor that has not quoted yet. */
  unsendRfq: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const projectId = projectIdOf(req);
    const { vendorOrgId } = req.params;
    if (!isUuid(vendorOrgId)) throw createError(400, 'Invalid vendor org id');

    const result = await service(req).unsendRfq(
      { orgId: req.membership.orgId, membershipId: req.membership.membershipId },
      projectId,
      vendorOrgId,
    );

    req.log.info(
      {
        orgId: req.membership.orgId,
        projectId,
        vendorOrgId,
        membershipId: req.membership.membershipId,
      },
      'rfq unsent',
    );
    res.json(result);
  },

  /** The project's current RFQ recipient set. */
  listRecipients: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const projectId = projectIdOf(req);
    res.json(await service(req).listRecipients(req.membership.orgId, projectId));
  },

  /** The vendor's RFQ inbox — projects shared with the caller's (vendor) org. Mounted on the
   *  vendor tree, so `req.membership.orgId` is the vendor org. */
  listInbox: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    // Parsed + defaulted by validateQuery (see the route).
    const query: RfqInboxQuery = res.locals.query;
    res.json(await service(req).listInbox(req.membership.orgId, query));
  },

  /**
   * A vendor reads a shared project's full spec so it can quote. The service gates access
   * (shared with this vendor AND relationship active) and resolves the owning customer + kind;
   * here we dispatch to that kind's detail fetcher — the SAME detail the owner/platform sees.
   *
   // TODO: this currently returns the FULL owner detail. A vendor should only see a
   // quote-relevant subset — narrow this to a vendor-safe projection (a dedicated DTO per kind)
   // before exposing it beyond internal testing.
   */
  viewProject: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const projectId = projectIdOf(req);

    const { customerOrgId, type, rfq } = await service(req).resolveSharedProject(
      projectId,
      req.membership.orgId,
    );
    const detail = await detailFetchers(req)[type](customerOrgId, projectId);

    // Whether the CALLER has already copied this project — a fact about them, not about the
    // project, which is why it is added here rather than by the shared detail fetcher. Null for
    // every vendor but the platform one, which is the only org that can copy.
    const copy = await createProjectCopyRepository(req.db).findExistingCopy(
      projectId,
      req.membership.orgId,
    );
    res.json(toSharedProjectDetail(detail, rfq, copy?.copyProjectId ?? null));
  },
};
