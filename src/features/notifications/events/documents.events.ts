import { PORTAL_TYPES } from '../../../shared/constants/constants.js';
import { z } from '../../../shared/zod.js';
import { defineEvent } from './envelope.js';

/**
 * Document events — a file shared with other orgs on a project. The payload names only the orgs
 * this share added, never the file name: a name can itself give away what a project is doing.
 */

const documentSharedPayloadSchema = z.object({
  documentId: z.string().uuid(),
  projectId: z.string().uuid(),
  audiences: z
    .array(z.object({ orgId: z.string().uuid(), portalType: z.enum(PORTAL_TYPES) }))
    .min(1),
});

export const documentEvents = [
  defineEvent('document.shared', documentSharedPayloadSchema),
] as const;
