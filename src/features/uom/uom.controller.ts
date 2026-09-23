import type { Request, Response } from 'express';
import createError from 'http-errors';
import { createUomRepository } from './uom.repository.js';
import type {
  CreateUomInput,
  ListActiveUomsQuery,
  ListUomsQuery,
  UpdateUomInput,
} from './uom.schema.js';
import { createUomService } from './uom.service.js';

/** Composition roots: build the services with request-scoped repositories. */
const uomService = (req: Request) =>
  createUomService({ repo: createUomRepository(req.db) });

/** The platform membership a write is recorded against, or a 403. */
const membershipOf = (req: Request): { membershipId: string } => {
  if (!req.membership) throw createError(403, 'No platform membership');
  return { membershipId: req.membership.membershipId };
};

/**
 * The code from the path. Not shape-checked here: an unrecognised code is a 404 (no such unit),
 * the answer a well-formed unknown one gets too.
 */
const codeParam = (req: Request): string => {
  const value = req.params.code;
  if (!value) throw createError(400, 'Invalid code');
  return value;
};

/**
 * HTTP layer for the UOM list and requests. The route chain has already authenticated the caller,
 * resolved their membership and validated the body/query — so here we read the resolved context
 * and delegate.
 */
export const uomController = {
  // --- Neutral: any authenticated user ----------------------------------------

  listActive: async (req: Request, res: Response): Promise<void> => {
    // Parsed + defaulted by validateQuery (see the route).
    const query: ListActiveUomsQuery = res.locals.query;
    res.json(await uomService(req).listActive(query));
  },

  // --- Platform ---------------------------------------------------------------

  list: async (req: Request, res: Response): Promise<void> => {
    const query: ListUomsQuery = res.locals.query;
    res.json(await uomService(req).list(query));
  },

  create: async (req: Request, res: Response): Promise<void> => {
    const { membershipId } = membershipOf(req);
    const data: CreateUomInput = req.body;

    const uom = await uomService(req).create(data, membershipId);

    // The code is derived rather than chosen, so this line is also the record of what the name
    // became — the first thing to look at when someone insists they asked for something else.
    req.log.info(
      { uomCode: uom.code, name: uom.name, category: uom.category },
      'unit of measure created',
    );
    res.status(201).json(uom);
  },

  update: async (req: Request, res: Response): Promise<void> => {
    const data: UpdateUomInput = req.body;

    const uom = await uomService(req).update(codeParam(req), data);

    req.log.info(
      // The status is logged on every edit, not only when it changed: retirement is the change here
      // with consequences for every line written afterwards, and this is where it is traced from.
      { uomCode: uom.code, status: uom.status, fields: Object.keys(data) },
      'unit of measure updated',
    );
    res.json(uom);
  },
};
