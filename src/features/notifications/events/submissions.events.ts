import { z } from '../../../shared/zod.js';
import { defineEvent } from './envelope.js';

/**
 * Submission events — feedback an org sends to Elecbits. The message itself stays in the
 * submissions inbox; the notification only says that one arrived.
 */

export const submissionEvents = [
  defineEvent('submission.created', z.object({ submissionId: z.string().uuid() })),
] as const;
