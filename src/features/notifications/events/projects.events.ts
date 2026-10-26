import { z } from '../../../shared/zod.js';
import { defineEvent } from './envelope.js';

/**
 * Component sourcing, PCB assembly and PCB fabrication events — the project landing with the
 * sourcing vendor, and each step of a quote (docs/43). The RFQ share is in `rfq.events.ts`.
 *
 * Like box build, the services return no customer org or names and the emitter may not read, so
 * these payloads carry ids plus counts, and the processor loads the rest (`ProjectContext`).
 */

const projectPayloadSchema = z.object({ projectId: z.string().uuid() });

const vendorPayloadSchema = projectPayloadSchema.extend({
  vendorOrgId: z.string().uuid(),
});

/** Sourcing quotes are per BOM line, so its events say how many lines moved; fab and assembly
 *  quote a whole project, so theirs carry null. */
const quotePayloadSchema = vendorPayloadSchema.extend({
  lineCount: z.number().int().positive().nullable(),
});

/** The org selections the customer accepted — the processor resolves each to its vendor. */
const acceptedPayloadSchema = projectPayloadSchema.extend({
  selectionIds: z.array(z.string().uuid()).min(1),
});

export const projectEvents = [
  defineEvent('project.received', projectPayloadSchema),
  defineEvent('quote.drafted', quotePayloadSchema),
  defineEvent('quote.submitted', quotePayloadSchema),
  defineEvent('quote.withdrawn', quotePayloadSchema),
  defineEvent('quote.accepted', acceptedPayloadSchema),
] as const;
