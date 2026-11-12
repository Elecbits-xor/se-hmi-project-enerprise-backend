import { ORG_TERMS_KINDS } from '../../../shared/constants/constants.js';
import { z } from '../../../shared/zod.js';
import { defineEvent } from './envelope.js';

/**
 * Terms events — an org saving a new set of purchase or sales terms. The service returns the
 * terms, so the payload carries what the rule prints; `kind` also says which face it belongs to
 * (purchase terms are the customer's, sales terms the vendor's).
 */

const termsCreatedPayloadSchema = z.object({
  termsId: z.string().uuid(),
  kind: z.enum(ORG_TERMS_KINDS),
  title: z.string(),
});

export const termsEvents = [
  defineEvent('terms.created', termsCreatedPayloadSchema),
] as const;
