import type { Request, Response } from 'express';
import createError from 'http-errors';
import { createMslRepository } from './msl.repository.js';
import type {
  CreateMslLevelInput,
  ListActiveMslLevelsQuery,
  ListMslLevelsQuery,
  UpdateMslLevelInput,
} from './msl.schema.js';
import { createMslService } from './msl.service.js';

/** Composition root: build the service with a request-scoped repository. */
const service = (req: Request) => createMslService({ repo: createMslRepository(req.db) });

/** The platform membership the write is recorded against, or a 403. */
const membershipOf = (req: Request): string => {
  if (!req.membership) throw createError(403, 'No platform membership');
  return req.membership.membershipId;
};

/**
 * The code from the path. Not shape-checked here: an unrecognised code is a 404 (no such level),
 * the answer a well-formed unknown one gets too, and the service folds case first so `MSL-3` finds
 * the level rather than nothing.
 */
const codeParam = (req: Request): string => {
  const value = req.params.code;
  if (!value) throw createError(400, 'Invalid code');
  return value;
};

/**
 * HTTP layer for the MSL list. The route chain has already authenticated the caller, resolved
 * their membership and validated the body/query — so here we read the resolved context and
 * delegate.
 */
export const mslController = {
  // --- Neutral: any authenticated user ----------------------------------------

  listActive: async (req: Request, res: Response): Promise<void> => {
    // Parsed + defaulted by validateQuery (see the route).
    const query: ListActiveMslLevelsQuery = res.locals.query;
    res.json(await service(req).listActive(query));
  },

  // --- Platform ---------------------------------------------------------------

  list: async (req: Request, res: Response): Promise<void> => {
    const query: ListMslLevelsQuery = res.locals.query;
    res.json(await service(req).list(query));
  },

  create: async (req: Request, res: Response): Promise<void> => {
    const data: CreateMslLevelInput = req.body;

    const level = await service(req).create(data, membershipOf(req));

    // The set comes from a published standard, so adding one is worth a line of its own: it either
    // follows a revision of J-STD-020, or it is a mistake somebody will want to trace.
    req.log.info(
      { mslCode: level.code, name: level.name, floorLife: level.floorLife },
      'moisture sensitivity level added',
    );
    res.status(201).json(level);
  },

  update: async (req: Request, res: Response): Promise<void> => {
    const data: UpdateMslLevelInput = req.body;

    const level = await service(req).update(codeParam(req), data);

    req.log.info(
      // The status is logged on every edit: withdrawing a level changes what may be stored from
      // then on, and this is where that is traced from.
      { mslCode: level.code, status: level.status, fields: Object.keys(data) },
      'moisture sensitivity level updated',
    );
    res.json(level);
  },
};
