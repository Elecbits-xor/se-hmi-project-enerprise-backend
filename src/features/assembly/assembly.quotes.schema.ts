import { CURRENCIES } from '../../shared/constants/constants.js';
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
    currency: z.enum(CURRENCIES),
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

/** An offer as the LIST returns it: the quoting org and the author's membership are each
 *  resolved to `{ id, name }` (member name null if unset; the whole membership null if the
 *  member has since been removed) so the owner sees who quoted without a second lookup. */
export const assemblyQuoteOfferWithMemberSchema = assemblyQuoteOfferSchema
  .omit({ quotedByOrgId: true, quotedByMembershipId: true })
  .extend({
    quotedByOrg: z.object({ id: z.string().uuid(), name: z.string() }),
    quotedByMembership: z
      .object({ id: z.string().uuid(), name: z.string().nullable() })
      .nullable(),
  })
  .openapi('AssemblyQuoteOfferWithMember');

export type AssemblyQuoteOfferWithMember = z.infer<
  typeof assemblyQuoteOfferWithMemberSchema
>;

/** A quoting org's own offers on a project (its team's + the owner's), plus which offer it has
 *  currently forwarded to the client (`forwardedOfferId`, null if none yet) — the list an
 *  admin/owner reads to pick one to forward. */
export const assemblyQuoteListSchema = z
  .object({
    offers: z.array(assemblyQuoteOfferWithMemberSchema),
    forwardedOfferId: z.string().uuid().nullable(),
  })
  .openapi('AssemblyQuoteList');

export type AssemblyQuoteList = z.infer<typeof assemblyQuoteListSchema>;

/** Set which of the caller org's own team offers is forwarded to the client — or clear it. A
 *  non-null `offerId` forwards/switches to that offer (which must belong to this project and the
 *  caller's org); `null` un-forwards (clears the org's pick). */
export const setForwardedOfferSchema = z
  .object({
    offerId: z.string().uuid().nullable(),
  })
  .strict()
  .openapi('SetForwardedOffer');

export type SetForwardedOfferInput = z.infer<typeof setForwardedOfferSchema>;

/** A forwarded quote as the CUSTOMER sees it: the quoting ORG (not its internal member) plus
 *  the offer pricing, and `selectionId` — the tier-2 org selection the customer accepts. Omits
 *  the vendor's internal fields (author membership, quote-sheet id, quoted-by-org id — the org
 *  is surfaced as `quotedByOrg` instead). */
export const customerForwardedQuoteSchema = assemblyQuoteOfferSchema
  .omit({ assemblyQuoteId: true, quotedByOrgId: true, quotedByMembershipId: true })
  .extend({
    selectionId: z.string().uuid(),
    quotedByOrg: z.object({ id: z.string().uuid(), name: z.string() }),
  })
  .openapi('CustomerForwardedQuote');

export type CustomerForwardedQuote = z.infer<typeof customerForwardedQuoteSchema>;

/** The customer's view of a project's quotes: every quoting org's forwarded offer (one per org),
 *  plus which selection (if any) the customer has already accepted. */
export const customerQuoteListSchema = z
  .object({
    acceptedSelectionId: z.string().uuid().nullable(),
    quotes: z.array(customerForwardedQuoteSchema),
  })
  .openapi('CustomerQuoteList');

export type CustomerQuoteList = z.infer<typeof customerQuoteListSchema>;

/** The customer's quote decision — accept one forwarded quote, or clear it. `selectionId` is a
 *  tier-2 org selection id (from the compare list); non-null accepts it, `null` un-selects. */
export const setAcceptedQuoteSchema = z
  .object({ selectionId: z.string().uuid().nullable() })
  .strict()
  .openapi('SetAcceptedQuote');

export type SetAcceptedQuoteInput = z.infer<typeof setAcceptedQuoteSchema>;

/** Result of the accept/clear — the currently accepted selection (null once cleared). */
export const acceptedQuoteResultSchema = z
  .object({ acceptedSelectionId: z.string().uuid().nullable() })
  .openapi('AcceptedQuoteResult');

export type AcceptedQuoteResult = z.infer<typeof acceptedQuoteResultSchema>;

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
