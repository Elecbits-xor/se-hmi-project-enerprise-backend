import type { Request, Response } from 'express';
import createError from 'http-errors';
import type { InboxOwner } from './notifications.inbox.repository.js';
import { createInboxRepository } from './notifications.inbox.repository.js';
import type { InboxListQuery, MarkReadInput } from './notifications.inbox.schema.js';
import { createInboxService } from './notifications.inbox.service.js';

/** Composition root: the inbox service over the request-scoped DB. */
const service = (req: Request) =>
  createInboxService({ repo: createInboxRepository(req.db) });

/** Whose inbox: always the caller's own membership in the org from the path. */
const ownerOf = (req: Request): InboxOwner => {
  if (!req.membership) throw createError(403, 'No organization membership');
  return { membershipId: req.membership.membershipId, orgId: req.membership.orgId };
};

export const inboxController = {
  list: async (req: Request, res: Response): Promise<void> => {
    const query: InboxListQuery = res.locals.query;
    res.json(await service(req).list(ownerOf(req), query));
  },

  unreadCount: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).unreadCount(ownerOf(req)));
  },

  markRead: async (req: Request, res: Response): Promise<void> => {
    const data: MarkReadInput = req.body;
    res.json(await service(req).markRead(ownerOf(req), data.ids));
  },

  markAllRead: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).markAllRead(ownerOf(req)));
  },
};
