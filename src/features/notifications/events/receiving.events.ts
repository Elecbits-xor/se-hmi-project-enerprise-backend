import { z } from '../../../shared/zod.js';
import { defineEvent } from './envelope.js';

/**
 * Receiving events — goods arriving at the customer: an inward booked, a discrepancy found on
 * it, and its GRN created, issued or cancelled. Each concerns only the receiving org's team. The
 * services return the records, so the payloads carry the numbers the rules print.
 */

const uuid = z.string().uuid();

const inwardPayloadSchema = z.object({
  inwardId: uuid,
  inwardNumber: z.string(),
  vendorName: z.string().nullable(),
});

const discrepancyPayloadSchema = z.object({
  inwardId: uuid,
  discrepancyId: uuid,
  discrepancyNumber: z.string(),
  category: z.string(),
});

const grnPayloadSchema = z.object({
  grnId: uuid,
  grnNumber: z.string(),
  inwardNumber: z.string().nullable(),
  vendorName: z.string().nullable(),
  // Whoever raised the GRN — the participant an issue or cancel goes back to.
  createdByMembershipId: uuid.nullable(),
});

export const receivingEvents = [
  defineEvent('inward.created', inwardPayloadSchema),
  defineEvent('inward.discrepancy_recorded', discrepancyPayloadSchema),
  defineEvent('grn.created', grnPayloadSchema),
  defineEvent('grn.issued', grnPayloadSchema),
  defineEvent('grn.cancelled', grnPayloadSchema.extend({ reason: z.string() })),
] as const;
