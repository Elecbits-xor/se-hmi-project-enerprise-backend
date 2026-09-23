import type { Request, Response } from 'express';
import createError from 'http-errors';
import { createPackagingRepository } from './packaging.repository.js';
import type {
  CreatePackagingInput,
  ListActivePackagingsQuery,
  ListPackagingsQuery,
  UpdatePackagingInput,
} from './packaging.schema.js';
import { createPackagingService } from './packaging.service.js';

/** Composition root: build the service with a request-scoped repository. */
const service = (req: Request) =>
  createPackagingService({ repo: createPackagingRepository(req.db) });

/** The platform membership the write is recorded against, or a 403. */
const membershipOf = (req: Request): string => {
  if (!req.membership) throw createError(403, 'No platform membership');
  return req.membership.membershipId;
};

/**
 * The code from the path. Not shape-checked here: an unrecognised code is a 404 (no such
 * packaging), the same answer a well-formed unknown one gets, and the service folds case first so
 * `PKG-REEL` finds the form rather than nothing.
 */
const codeParam = (req: Request): string => {
  const value = req.params.code;
  if (!value) throw createError(400, 'Invalid code');
  return value;
};

/**
 * HTTP layer for the packaging list. The route chain has already authenticated the caller,
 * resolved their membership and validated the body/query — so here we read the resolved context
 * and delegate.
 */
export const packagingController = {
  // --- Neutral: any authenticated user ----------------------------------------

  listActive: async (req: Request, res: Response): Promise<void> => {
    // Parsed + defaulted by validateQuery (see the route).
    const query: ListActivePackagingsQuery = res.locals.query;
    res.json(await service(req).listActive(query));
  },

  // --- Platform ---------------------------------------------------------------

  list: async (req: Request, res: Response): Promise<void> => {
    const query: ListPackagingsQuery = res.locals.query;
    res.json(await service(req).list(query));
  },

  create: async (req: Request, res: Response): Promise<void> => {
    const data: CreatePackagingInput = req.body;

    const packaging = await service(req).create(data, membershipOf(req));

    // The code and symbol are derived rather than chosen, so this line is the record of what the
    // name became — the first thing to look at when someone insists they asked for something else.
    req.log.info(
      { packagingCode: packaging.code, name: packaging.name, symbol: packaging.symbol },
      'packaging created',
    );
    res.status(201).json(packaging);
  },

  update: async (req: Request, res: Response): Promise<void> => {
    const data: UpdatePackagingInput = req.body;

    const packaging = await service(req).update(codeParam(req), data);

    req.log.info(
      // The status is logged on every edit, not only when it changed: retirement is the change with
      // consequences for every line written afterwards, and this is where it is traced from.
      {
        packagingCode: packaging.code,
        status: packaging.status,
        fields: Object.keys(data),
      },
      'packaging updated',
    );
    res.json(packaging);
  },
};
