import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createIdentityRepository } from '../auth/identity.repository.js';
import { createDocumentsRepository } from '../documents/documents.repository.js';
import { createProjectsRepository } from '../projects/projects.repository.js';
import { createRfqRepository } from '../rfq/rfq.repository.js';
import { createRfqService } from '../rfq/rfq.service.js';
import { createChatRepository } from './chat.repository.js';
import type { ChatListQuery, SendChatMessageInput } from './chat.schema.js';
import { createChatService } from './chat.service.js';

/** Composition root: wire the chat service with its request-scoped repositories — the documents
 *  repo (proving an attachment belongs to its sender), the projects repo (platform's "do I own
 *  this project" check), and the RFQ gate (the vendor-involving access checks). */
const service = (req: Request) =>
  createChatService({
    repo: createChatRepository(req.db),
    documents: createDocumentsRepository(req.db),
    projects: createProjectsRepository(req.db),
    identity: createIdentityRepository(req.db),
    rfq: createRfqService({ repo: createRfqRepository(req.db) }),
  });

/** The project id from the path, validated — a non-uuid would reach Postgres as a cast error
 *  rather than a clean 400. */
const projectIdOf = (req: Request): string => {
  const { projectId } = req.params;
  if (!isUuid(projectId)) throw createError(400, 'Invalid project id');
  return projectId;
};

/** The vendor id from the path — customer tree only, where it names WHICH invited vendor's
 *  thread is being addressed. On the vendor tree the caller's own org fills that role. */
const vendorOrgIdOf = (req: Request): string => {
  const { vendorOrgId } = req.params;
  if (!isUuid(vendorOrgId)) throw createError(400, 'Invalid vendor organization id');
  return vendorOrgId;
};

/** The platform org id from the path — customer tree only, where the caller has no platform
 *  membership to infer it from and so must name it. The service still verifies the org actually
 *  holds platform access; this only rejects a malformed id before any query runs. */
const platformOrgIdOf = (req: Request): string => {
  const { platformOrgId } = req.params;
  if (!isUuid(platformOrgId)) throw createError(400, 'Invalid platform organization id');
  return platformOrgId;
};

/**
 * HTTP layer for project chat. The chain has authenticated the caller and loaded their
 * membership (customer-face on the customer tree, vendor-face on the vendor tree); handlers read
 * the resolved context and delegate. Whether the caller may actually see or write this
 * particular thread is decided in the service, not here — membership alone proves only that
 * they belong to the org in the path.
 */
export const chatController = {
  // --- Customer ---
  listForCustomer: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const query: ChatListQuery = res.locals.query;
    res.json(
      await service(req).listForCustomer(
        req.membership.orgId,
        projectIdOf(req),
        vendorOrgIdOf(req),
        query,
      ),
    );
  },

  sendAsCustomer: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const projectId = projectIdOf(req);
    const vendorOrgId = vendorOrgIdOf(req);
    const data: SendChatMessageInput = req.body;
    const message = await service(req).sendAsCustomer(
      { customerOrgId: req.membership.orgId, membershipId: req.membership.membershipId },
      projectId,
      vendorOrgId,
      data,
    );
    // No body logged — a message is user content. The ids are enough to trace the exchange.
    req.log.info(
      { orgId: req.membership.orgId, projectId, vendorOrgId, messageId: message.id },
      'chat message sent',
    );
    res.status(201).json(message);
  },

  // --- Customer -> platform ---
  // The same thread staff read from their own tree; the platform org is named in the path because
  // a customer has no platform membership to infer it from.

  listCustomerWithPlatform: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const query: ChatListQuery = res.locals.query;
    res.json(
      await service(req).listCustomerWithPlatform(
        req.membership.orgId,
        projectIdOf(req),
        platformOrgIdOf(req),
        query,
      ),
    );
  },

  sendCustomerToPlatform: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const projectId = projectIdOf(req);
    const platformOrgId = platformOrgIdOf(req);
    const data: SendChatMessageInput = req.body;
    const message = await service(req).sendCustomerToPlatform(
      { customerOrgId: req.membership.orgId, membershipId: req.membership.membershipId },
      projectId,
      platformOrgId,
      data,
    );
    req.log.info(
      { orgId: req.membership.orgId, projectId, platformOrgId, messageId: message.id },
      'chat message sent',
    );
    res.status(201).json(message);
  },

  // --- Vendor ---
  listForVendor: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const query: ChatListQuery = res.locals.query;
    res.json(
      await service(req).listForVendor(req.membership.orgId, projectIdOf(req), query),
    );
  },

  sendAsVendor: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const projectId = projectIdOf(req);
    const data: SendChatMessageInput = req.body;
    const message = await service(req).sendAsVendor(
      { vendorOrgId: req.membership.orgId, membershipId: req.membership.membershipId },
      projectId,
      data,
    );
    req.log.info(
      { orgId: req.membership.orgId, projectId, messageId: message.id },
      'chat message sent',
    );
    res.status(201).json(message);
  },

  // --- Vendor -> platform ---
  // The vendor's end of the thread staff opened with them about someone else's project.

  listVendorWithPlatform: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const query: ChatListQuery = res.locals.query;
    res.json(
      await service(req).listVendorWithPlatform(
        req.membership.orgId,
        projectIdOf(req),
        platformOrgIdOf(req),
        query,
      ),
    );
  },

  sendVendorToPlatform: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const projectId = projectIdOf(req);
    const platformOrgId = platformOrgIdOf(req);
    const data: SendChatMessageInput = req.body;
    const message = await service(req).sendVendorToPlatform(
      { vendorOrgId: req.membership.orgId, membershipId: req.membership.membershipId },
      projectId,
      platformOrgId,
      data,
    );
    req.log.info(
      { orgId: req.membership.orgId, projectId, platformOrgId, messageId: message.id },
      'chat message sent',
    );
    res.status(201).json(message);
  },

  // --- Platform (god-mode) ---
  // The target org comes from the PATH (the project's owner or one of its invited vendors — the
  // service tells the two apart) and the platform's own org from the acting staff member's
  // membership. That split is the same one uploadForOrg uses: org from context, actor from the
  // platform membership.

  listForPlatform: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No platform membership');
    const query: ChatListQuery = res.locals.query;
    res.json(
      await service(req).listForPlatform(
        req.params.orgId,
        projectIdOf(req),
        req.membership.orgId,
        query,
      ),
    );
  },

  sendAsPlatform: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No platform membership');
    const projectId = projectIdOf(req);
    const data: SendChatMessageInput = req.body;
    const message = await service(req).sendAsPlatform(
      {
        targetOrgId: req.params.orgId,
        platformOrgId: req.membership.orgId,
        membershipId: req.membership.membershipId,
      },
      projectId,
      data,
    );
    req.log.info(
      {
        targetOrgId: req.params.orgId,
        platformOrgId: req.membership.orgId,
        projectId,
        membershipId: req.membership.membershipId,
        messageId: message.id,
      },
      'platform chat message sent',
    );
    res.status(201).json(message);
  },
};
