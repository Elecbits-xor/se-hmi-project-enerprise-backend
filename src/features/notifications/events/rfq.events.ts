import { z } from '../../../shared/zod.js';
import { defineEvent } from './envelope.js';

/**
 * RFQ events — a customer sharing a project with a vendor (docs/43).
 *
 * The RFQ endpoint serves every project type and its service returns no names, so the payload
 * carries ids only and the processor loads the project's type, name and parties.
 */

const rfqSentPayloadSchema = z.object({
  projectId: z.string().uuid(),
  vendorOrgId: z.string().uuid(),
});

export const rfqEvents = [defineEvent('rfq.sent', rfqSentPayloadSchema)] as const;
