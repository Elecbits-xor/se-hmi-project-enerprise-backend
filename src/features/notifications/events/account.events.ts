import { z } from '../../../shared/zod.js';
import { defineEvent } from './envelope.js';

/**
 * Account events — someone confirming the account they signed up for. The actor is the owner
 * membership `/signup` created, so the payload carries nothing; the processor loads the names.
 */

export const accountEvents = [defineEvent('account.signed_up', z.object({}))] as const;
