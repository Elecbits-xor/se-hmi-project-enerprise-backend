import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { returnNoteEvents } from '../notifications/emitters/quality.emitter.js';
import { withNotifications } from '../notifications/withNotifications.js';
import { createVendorReturnNoteRepository } from './ncr.return-note.repository.js';
import { createVendorReturnNoteService } from './ncr.return-note.service.js';
import type {
  CreateVendorReturnNoteInput,
  ListEligibleNcrsQuery,
  ListVendorReturnNotesQuery,
} from './ncr.return-note.schema.js';

/** Composition root: a request-scoped service over the request's DbClient. */
const service = (req: Request) =>
  withNotifications(
    createVendorReturnNoteService({
      repo: createVendorReturnNoteRepository(req.db),
      db: req.db,
      log: req.log,
    }),
    returnNoteEvents,
  );

const context = (
  req: Request,
): { orgId: string; membershipId: string; userName: string } => {
  if (!req.membership) throw createError(403, 'No organization membership');
  // The person's own name, as the note prints it. The mail handle is the last resort for a
  // user who has never set one, since a printed document should name a person.
  const userName =
    req.membership.userName?.trim() || req.auth?.email?.split('@')[0] || 'Unknown user';
  return {
    orgId: req.membership.orgId,
    membershipId: req.membership.membershipId,
    userName,
  };
};

const idParam = (req: Request): string => {
  const value = req.params.id;
  if (!isUuid(value)) throw createError(400, 'Invalid id');
  return value;
};

/** HTTP only: read the validated input, call the service, send the result. */
export const ncrReturnNoteController = {
  listNotes: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const query: ListVendorReturnNotesQuery = res.locals.query;
    res.json(await service(req).listNotes(orgId, query));
  },

  listEligibleNcrs: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const query: ListEligibleNcrsQuery = res.locals.query;
    res.json(await service(req).listEligibleNcrs(orgId, query));
  },

  getNote: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    res.json(await service(req).getNote(orgId, idParam(req)));
  },

  createNote: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId, userName } = context(req);
    const data: CreateVendorReturnNoteInput = req.body;
    const note = await service(req).createNote(orgId, data, { membershipId, userName });
    req.log.info(
      {
        orgId,
        noteId: note.id,
        noteNumber: note.noteNumber,
        noteType: note.noteType,
        ncrCount: note.lineCount,
      },
      'vendor return note issued',
    );
    res.status(201).json(note);
  },
};
