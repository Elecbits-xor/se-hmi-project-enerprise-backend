import type { Request, Response } from 'express';
import createError from 'http-errors';
import { createUomRepository } from './uom.repository.js';
import type { CreateUomInput, ListUomsQuery, UpdateUomInput } from './uom.schema.js';
import { createUomService } from './uom.service.js';

/** Composition root: build the UOM service with a request-scoped repository. */
const service = (req: Request) => createUomService({ repo: createUomRepository(req.db) });

/** The caller's resolved org + membership, or a 403. Every handler needs the org, and the writes
 *  need the membership, so the check lives in one place rather than at the top of each. */
const context = (req: Request): { orgId: string; membershipId: string } => {
  if (!req.membership) throw createError(403, 'No organization membership');
  return { orgId: req.membership.orgId, membershipId: req.membership.membershipId };
};

/**
 * The code from the path. Not checked against the code pattern: an unrecognised one is a 404 (the
 * org holds no such unit), which is the same answer a well-formed unknown code gets, and the
 * service folds case first so `UOM-NOS` finds the unit rather than nothing.
 */
const codeParam = (req: Request): string => {
  const value = req.params.code;
  if (!value) throw createError(400, 'Invalid code');
  return value;
};

/**
 * HTTP layer for the UOM master. The route chain has already authenticated the caller, loaded their
 * membership and validated the body/query — so here we read the resolved context and delegate.
 */
export const uomController = {
  create: async (req: Request, res: Response): Promise<void> => {
    const ctx = context(req);
    const data: CreateUomInput = req.body;

    const uom = await service(req).create(data, ctx);

    // The code is derived rather than chosen, so this line is also the record of what the name
    // became — the first thing to look at when a client insists it asked for something else.
    req.log.info(
      { orgId: ctx.orgId, uomCode: uom.code, name: uom.name, category: uom.category },
      'unit of measure created',
    );

    res.status(201).json(uom);
  },

  list: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    // Parsed + defaulted by validateQuery (see the route).
    const query: ListUomsQuery = res.locals.query;
    res.json(await service(req).list(orgId, query));
  },

  get: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    res.json(await service(req).get(orgId, codeParam(req)));
  },

  update: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const data: UpdateUomInput = req.body;

    const uom = await service(req).update(orgId, codeParam(req), data);

    req.log.info(
      // The status is logged on every edit, not only when it changed: retirement is the change here
      // with consequences for every line written afterwards, and this is where it is traced from.
      { orgId, uomCode: uom.code, status: uom.status, fields: Object.keys(data) },
      'unit of measure updated',
    );

    res.json(uom);
  },
};
