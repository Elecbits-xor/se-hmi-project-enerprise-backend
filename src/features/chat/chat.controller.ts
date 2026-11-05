import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createIdentityRepository } from '../auth/identity.repository.js';
import { createDocumentsRepository } from '../documents/documents.repository.js';
import { createDocumentsService } from '../documents/documents.service.js';
import { chatEvents } from '../notifications/emitters/chat.emitter.js';
import { withNotifications } from '../notifications/withNotifications.js';
import { createProjectsRepository } from '../projects/projects.repository.js';
import { createRfqRepository } from '../rfq/rfq.repository.js';
import { createRfqService } from '../rfq/rfq.service.js';
import { createChatRepository } from './chat.repository.js';
import type {
  ChatListQuery,
  SendChatMessageInput,
  SendCustomerChatMessageInput,
} from './chat.schema.js';
import { createChatService } from './chat.service.js';
import type { ChatSide } from './chat.types.js';

/** Composition root: wire the chat service with its request-scoped repositories — the documents
 *  repo (proving an attachment belongs to its sender), the documents service (placing those
 *  attachments on the project), the projects repo (ownership checks), the identity repo
 *  (validating a claimed platform org), and the RFQ gate (vendor-involving checks). */
const service = (req: Request) => {
  // One repo instance, handed to both: the service's share gate reads the same rows the
  // attachment lookup does, and two would only be two pools of the same thing.
  const documents = createDocumentsRepository(req.db);
  // Attachments are shared through an unwrapped documents service, so a message announces itself
  // once, as a message, not again as a document share.
  return withNotifications(
    createChatService({
      repo: createChatRepository(req.db),
      documents,
      documentSharing: createDocumentsService({ repo: documents }),
      projects: createProjectsRepository(req.db),
      identity: createIdentityRepository(req.db),
      rfq: createRfqService({ repo: createRfqRepository(req.db) }),
    }),
    chatEvents,
  );
};

/** The project id from the path, validated — a non-uuid would reach Postgres as a cast error
 *  rather than a clean 400. Every chat route is project-scoped, so every handler needs this. */
const projectIdOf = (req: Request): string => {
  const { projectId } = req.params;
  if (!isUuid(projectId)) throw createError(400, 'Invalid project id');
  return projectId;
};

/** The thread id from the path — the `:threadId`-addressed endpoints (message history,
 *  mark-read). Format only; whether the caller actually belongs to this thread is the service's
 *  job (`assertThreadAccessible`), not this helper's. */
const threadIdOf = (req: Request): string => {
  const { threadId } = req.params;
  if (!isUuid(threadId)) throw createError(400, 'Invalid thread id');
  return threadId;
};

/**
 * This request's `ChatSide` — "my own org, on this face" — derived the same way on all three
 * portals: the caller's own membership org, under the label matching the tree they're on.
 * `portal` comes from `req.portalType` (see middleware/portal.ts), stamped by whichever tree's
 * composition root mounted the route, never from anything the client sends.
 */
const sideOf = (req: Request): ChatSide => {
  if (!req.membership) throw createError(403, 'No organization membership');
  if (!req.portalType || req.portalType === 'platform') {
    // Platform is reached only via the platform-specific handlers below, which build their own
    // ChatSide from the resolved platform org rather than calling this helper — a route wired
    // wrong enough to hit this is a server bug, not a client one.
    throw createError(500, 'Route is not bound to a customer or vendor portal');
  }
  return { kind: req.portalType, orgId: req.membership.orgId };
};

/**
 * HTTP layer for project chat. The same four project-scoped handlers below serve all three
 * portal routers unchanged (`chat.routes.ts` / `chat.vendor.routes.ts` / `chat.platform.routes.ts`
 * each mount the identical set) — the shape of the request is what differs per portal, not the
 * handler. Only sending genuinely branches per portal, because inferring which relation a NEW
 * message belongs to is inherently different per tree (see chat.service.ts).
 */
export const chatController = {
  listThreads: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const side = sideOf(req);
    res.json(
      await service(req).listThreads(side, projectIdOf(req), req.membership.membershipId),
    );
  },

  getMessages: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const query: ChatListQuery = res.locals.query;
    res.json(
      await service(req).getMessages(
        sideOf(req),
        projectIdOf(req),
        threadIdOf(req),
        query,
      ),
    );
  },

  markRead: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    await service(req).markRead(
      sideOf(req),
      projectIdOf(req),
      threadIdOf(req),
      req.membership.membershipId,
    );
    res.status(204).end();
  },

  unreadCount: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    res.json(
      await service(req).unreadBadge(
        sideOf(req),
        projectIdOf(req),
        req.membership.membershipId,
      ),
    );
  },

  sendAsCustomer: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const projectId = projectIdOf(req);
    const data: SendCustomerChatMessageInput = req.body;
    const message = await service(req).sendAsCustomer(
      { customerOrgId: req.membership.orgId, membershipId: req.membership.membershipId },
      projectId,
      data,
    );
    // No body logged — a message is user content. The ids are enough to trace the exchange.
    req.log.info(
      { orgId: req.membership.orgId, projectId, type: data.type, messageId: message.id },
      'chat message sent',
    );
    res.status(201).json(message);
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
      { orgId: req.membership.orgId, projectId, type: data.type, messageId: message.id },
      'chat message sent',
    );
    res.status(201).json(message);
  },

  // --- Platform (god-mode) ---
  // Every platform handler builds its own ChatSide from the acting staff member's OWN org
  // (`req.membership.orgId`, from their platform membership) rather than calling `sideOf` —
  // that helper derives a side from `req.portalType`, which is 'platform' here and deliberately
  // unusable for that purpose (see its comment). `:orgId` in the path is the project's owner,
  // proven by `loadTargetOrg` upstream; it is context for authorization and for inferring
  // type: 'customer' sends, never the side itself.

  listThreadsAsPlatform: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No platform membership');
    const side: ChatSide = { kind: 'platform', orgId: req.membership.orgId };
    res.json(
      await service(req).listThreads(
        side,
        projectIdOf(req),
        req.membership.membershipId,
        req.params.orgId,
      ),
    );
  },

  getMessagesAsPlatform: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No platform membership');
    const side: ChatSide = { kind: 'platform', orgId: req.membership.orgId };
    const query: ChatListQuery = res.locals.query;
    res.json(
      await service(req).getMessages(side, projectIdOf(req), threadIdOf(req), query),
    );
  },

  markReadAsPlatform: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No platform membership');
    const side: ChatSide = { kind: 'platform', orgId: req.membership.orgId };
    await service(req).markRead(
      side,
      projectIdOf(req),
      threadIdOf(req),
      req.membership.membershipId,
    );
    res.status(204).end();
  },

  unreadCountAsPlatform: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No platform membership');
    const side: ChatSide = { kind: 'platform', orgId: req.membership.orgId };
    res.json(
      await service(req).unreadBadge(
        side,
        projectIdOf(req),
        req.membership.membershipId,
        req.params.orgId,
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
        type: data.type,
        messageId: message.id,
      },
      'platform chat message sent',
    );
    res.status(201).json(message);
  },
};
