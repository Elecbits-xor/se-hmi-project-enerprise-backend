import type { Request, Response } from 'express';
import createError from 'http-errors';
import { createDocumentKindRepository } from './document-kind.repository.js';
import type {
  CreateDocumentKindInput,
  ListActiveDocumentKindsQuery,
  ListDocumentKindsQuery,
  UpdateDocumentKindInput,
} from './document-kind.schema.js';
import { createDocumentKindService } from './document-kind.service.js';

/** Composition root: build the service with a request-scoped repository. */
const service = (req: Request) =>
  createDocumentKindService({ repo: createDocumentKindRepository(req.db) });

/** The platform membership the write is recorded against, or a 403. */
const membershipOf = (req: Request): string => {
  if (!req.membership) throw createError(403, 'No platform membership');
  return req.membership.membershipId;
};

/**
 * The code from the path. Not shape-checked here: an unrecognised code is a 404 (no such kind),
 * and the service folds case first so `Banking` finds the kind rather than nothing.
 */
const codeParam = (req: Request): string => {
  const value = req.params.code;
  if (!value) throw createError(400, 'Invalid code');
  return value;
};

/**
 * HTTP layer for the document kinds. The route chain has already authenticated the caller,
 * resolved their membership and validated the body/query — so here we read the resolved context
 * and delegate.
 */
export const documentKindController = {
  // --- Neutral: any authenticated user ----------------------------------------

  listActive: async (req: Request, res: Response): Promise<void> => {
    // Parsed + defaulted by validateQuery (see the route).
    const query: ListActiveDocumentKindsQuery = res.locals.query;
    res.json(await service(req).listActive(query));
  },

  // --- Platform ---------------------------------------------------------------

  list: async (req: Request, res: Response): Promise<void> => {
    const query: ListDocumentKindsQuery = res.locals.query;
    res.json(await service(req).list(query));
  },

  create: async (req: Request, res: Response): Promise<void> => {
    const data: CreateDocumentKindInput = req.body;

    const kind = await service(req).create(data, membershipOf(req));

    req.log.info({ documentKindCode: kind.code, name: kind.name }, 'document kind added');
    res.status(201).json(kind);
  },

  update: async (req: Request, res: Response): Promise<void> => {
    const data: UpdateDocumentKindInput = req.body;

    const kind = await service(req).update(codeParam(req), data);

    req.log.info(
      // The status is logged on every edit: withdrawing a kind changes what may be labelled from
      // then on, and this is where that is traced from.
      { documentKindCode: kind.code, status: kind.status, fields: Object.keys(data) },
      'document kind updated',
    );
    res.json(kind);
  },
};
