import { z } from '../../../shared/zod.js';
import { defineEvent } from './envelope.js';

/**
 * PCB assembly events — the project landing with the sourcing vendor, and each step of a quote
 * (docs/43, docs/44). An assembly quote covers the whole project, so no line counts.
 *
 * The services return no customer org or names and the emitter may not read, so payloads carry
 * ids only, and the processor loads the rest (`ProjectContext`).
 */

const projectPayloadSchema = z.object({ projectId: z.string().uuid() });

const vendorPayloadSchema = projectPayloadSchema.extend({
  vendorOrgId: z.string().uuid(),
});

/** The org selection the customer accepted — the processor resolves it to its vendor. */
const acceptedPayloadSchema = projectPayloadSchema.extend({
  selectionIds: z.array(z.string().uuid()).min(1),
});

export const assemblyEvents = [
  defineEvent('assembly.project_received', projectPayloadSchema),
  defineEvent('assembly.quote_drafted', vendorPayloadSchema),
  defineEvent('assembly.quote_submitted', vendorPayloadSchema),
  defineEvent('assembly.quote_withdrawn', vendorPayloadSchema),
  defineEvent('assembly.quote_accepted', acceptedPayloadSchema),
] as const;
