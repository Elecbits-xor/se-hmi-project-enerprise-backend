import { z } from '../../shared/zod.js';

/**
 * Assembly-quote schemas (see docs/14). A quoting-side member (platform staff today, vendor
 * later) submits an OFFER for an assembly project. `subtotal`/`total` are NOT accepted from
 * the client — the backend computes them from the cost lines (`Σ quantity × unitCost`).
 */

// One cost line, as the frontend sends it. `unitCost` is rupees (major units — the vendor
// quotes in rupees; we store paise). `amortization` marks a one-time cost spread over the run
// (informational; it doesn't change the Σ today).
const costLineSchema = z.object({
  unitType: z.string().trim().min(1), // e.g. "assembly_smt", "setup", "stencil"
  label: z.string().trim().min(1), // human description, e.g. "220 placements/board"
  quantity: z.number().int().positive(),
  unitCost: z.number().positive(), // rupees, may be fractional (e.g. 1250.5)
  amortization: z.boolean().default(false),
});

/** Add / modify an offer. `currency` + `boardsCount` describe the quote; `costBreakdown` is
 *  priced server-side. `projectId`/org come from the path, the author from the caller. */
export const addAssemblyQuoteSchema = z
  .object({
    currency: z.string().trim().length(3).toUpperCase(),
    boardsCount: z.number().int().positive(),
    note: z.string().trim().max(2000).optional(),
    costBreakdown: z.array(costLineSchema).min(1),
  })
  .strict()
  .openapi('AddAssemblyQuote');

export type AddAssemblyQuoteInput = z.infer<typeof addAssemblyQuoteSchema>;

/** An offer as returned. Money is in rupees (major units) as quoted; the assembly checkout
 *  contributor converts to paise. `costBreakdown` is echoed exactly as submitted. */
export const assemblyQuoteOfferSchema = z
  .object({
    id: z.string().uuid(),
    assemblyQuoteId: z.string().uuid(),
    projectId: z.string().uuid(),
    quotedByOrgId: z.string().uuid(), // the vendor/platform org that authored it
    quotedByMembershipId: z.string().uuid().nullable(), // the person (null if since removed)
    currency: z.string(),
    boardsCount: z.number().int(),
    costBreakdown: z.array(costLineSchema), // the submitted lines, as-is
    subtotalAmount: z.number(), // rupees — Σ quantity × unitCost
    totalAmount: z.number(), // rupees; converted to paise at checkout
    note: z.string().nullable(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('AssemblyQuoteOffer');

export type AssemblyQuoteOffer = z.infer<typeof assemblyQuoteOfferSchema>;

/** Forward (send to client) one of the caller org's own team member offers. The offer must
 *  belong to this project and to the caller's org. */
export const forwardAssemblyQuoteSchema = z
  .object({
    offerId: z.string().uuid(),
  })
  .strict()
  .openapi('ForwardAssemblyQuote');

export type ForwardAssemblyQuoteInput = z.infer<typeof forwardAssemblyQuoteSchema>;

/** A quoting org's forwarded pick — which of its member offers it sends to the client. */
export const assemblyQuoteOrgSelectionSchema = z
  .object({
    id: z.string().uuid(),
    assemblyQuoteId: z.string().uuid(),
    projectId: z.string().uuid(),
    quotedByOrgId: z.string().uuid(), // the vendor/platform org that forwarded
    selectedOfferId: z.string().uuid().nullable(), // the forwarded member offer
    selectedByMembershipId: z.string().uuid().nullable(), // the admin who forwarded
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('AssemblyQuoteOrgSelection');

export type AssemblyQuoteOrgSelection = z.infer<typeof assemblyQuoteOrgSelectionSchema>;
