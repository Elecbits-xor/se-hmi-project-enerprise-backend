import { z } from '../../../shared/zod.js';
import { defineEvent } from './envelope.js';

/**
 * Component sourcing events — the project landing with the sourcing vendor, and each step of a
 * quote (docs/43, docs/44). Sourcing quotes are per BOM line, so each quote step says how many
 * lines moved.
 *
 * The services return no customer org or names and the emitter may not read, so payloads carry
 * ids plus counts, and the processor loads the rest (`ProjectContext`).
 */

const projectPayloadSchema = z.object({ projectId: z.string().uuid() });

const linesPayloadSchema = projectPayloadSchema.extend({
  vendorOrgId: z.string().uuid(),
  lineCount: z.number().int().positive(),
});

/** The org selections the customer accepted — the processor resolves each to its vendor. */
const acceptedPayloadSchema = projectPayloadSchema.extend({
  selectionIds: z.array(z.string().uuid()).min(1),
});

export const sourcingEvents = [
  defineEvent('sourcing.project_received', projectPayloadSchema),
  defineEvent('sourcing.quote_drafted', linesPayloadSchema),
  defineEvent('sourcing.quote_submitted', linesPayloadSchema),
  defineEvent('sourcing.quote_withdrawn', linesPayloadSchema),
  defineEvent('sourcing.quote_accepted', acceptedPayloadSchema),
] as const;
