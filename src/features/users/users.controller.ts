import type { Request, Response } from 'express';
import createError from 'http-errors';
import { createUsersRepository } from './users.repository.js';
import type { ListPlatformUsersQuery } from './users.schema.js';
import { createUsersService } from './users.service.js';

/** Composition root: wire the service with the repository bound to the request-scoped db. */
const service = (req: Request) =>
  createUsersService({ repo: createUsersRepository(req.db) });

/**
 * HTTP layer for the platform user directory. The route chain has authenticated the caller,
 * loaded their platform membership (the god-mode gate), and validated the query.
 */
export const usersController = {
  listUsers: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No platform membership');

    // Parsed + defaulted by validateQuery (see the route).
    const query: ListPlatformUsersQuery = res.locals.query;
    const result = await service(req).listUsers(query);
    // Cross-tenant read of every user's identity — logged with the actor for the record.
    req.log.info(
      {
        actorUserId: req.auth?.userId,
        hasSearch: Boolean(query.search),
        limit: query.limit,
        offset: query.offset,
        total: result.pagination.total,
      },
      'platform user list read',
    );
    res.json(result);
  },
};
