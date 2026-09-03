import {
  CURRENCIES,
  ENRICHMENT_STATUSES,
  OFFER_REASONS,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';

/**
 * Component-sourcing vendor-quoting schemas (mirrors fab.quotes.schema.ts). The shape differs
 * from fab in one way that drives everything else: a fab quote is one price for a whole project,
 * while a CS quote is one price per BOM LINE. So the write endpoints take arrays and the
 * forwarding decision is per line, not per project (docs/20 §2).
 *
 * A single line is simply an array of one — the endpoints do not special-case it.
 */

/** A price a vendor member enters for one BOM line. `quantity` is not accepted: it comes from the
 *  line (per-board qty × the project's board count), so a vendor cannot quote against a
 *  quantity the customer never asked for. */
export const csQuoteEntrySchema = z
  .object({
    lineId: z.string().uuid(),
    unitPrice: z.number().positive(),
    currency: z.enum(CURRENCIES),
    leadTimeDays: z.number().int().nonnegative().optional(),
    moq: z.number().int().positive().optional(),
    stock: z.number().int().nonnegative().optional(),
    packaging: z.string().trim().max(120).optional(),
  })
  .strict()
  .openapi('CsQuoteEntry');

export type CsQuoteEntry = z.infer<typeof csQuoteEntrySchema>;

/** Bulk add/update the caller's own offers. Upsert per (line, member): re-posting a line revises
 *  that member's price rather than failing, which is what makes revising a 100-line BOM usable. */
export const addCsQuotesSchema = z
  .object({ quotes: z.array(csQuoteEntrySchema).min(1).max(500) })
  .strict()
  .openapi('AddCsQuotes');

export type AddCsQuotesInput = z.infer<typeof addCsQuotesSchema>;

/** Edit ONE offer — the offer is named in the path, so `lineId` is not repeated here. This is the
 *  only way an org owner can change a price a different member entered (fab's author-or-owner
 *  rule); the bulk endpoint always writes as the caller. */
export const updateCsQuoteSchema = csQuoteEntrySchema
  .omit({ lineId: true })
  .openapi('UpdateCsQuote');

export type UpdateCsQuoteInput = z.infer<typeof updateCsQuoteSchema>;

/** One line's forwarding decision. `offerId: null` withdraws that line — it does NOT withdraw the
 *  whole quote, which is the meaning it carries in fab. */
export const csForwardEntrySchema = z
  .object({ lineId: z.string().uuid(), offerId: z.string().uuid().nullable() })
  .strict()
  .openapi('CsForwardEntry');

/** Bulk forward / withdraw, one transaction. A vendor with 60 priced lines forwards all 60 at
 *  once: a half-forwarded basket reads to the customer as a complete quote (docs/20 §11 case 8). */
export const setCsForwardedOffersSchema = z
  .object({ forwards: z.array(csForwardEntrySchema).min(1).max(500) })
  .strict()
  .openapi('SetCsForwardedOffers');

export type SetCsForwardedOffersInput = z.infer<typeof setCsForwardedOffersSchema>;

/**
 * One offer as the vendor sees it. `lineTotal` is derived (`unitPrice × adjustedQty`), not
 * stored — it is the figure the auto-forward ranks on, so returning it keeps the frontend from
 * recomputing it a different way. `isForwarded` is likewise derived, by comparing against the
 * line's forwarded pick; nothing on the offer row records it.
 */
export const csQuoteOfferSchema = z
  .object({
    id: z.string().uuid(),
    lineId: z.string().uuid(),
    // 'vendor' for a price a member entered; a provider name (digikey/mouser) for a fetched one.
    source: z.string(),
    // The author — null for an API-sourced offer (nobody wrote it) or a departed member.
    quotedByMembership: z
      .object({ id: z.string().uuid(), name: z.string().nullable() })
      .nullable(),
    currency: z.string().nullable(),
    unitPrice: z.string().nullable(), // numeric column, as stored — no float rounding in transit
    quantity: z.number().int(), // the order qty this was priced against
    adjustedQty: z.number().int().nullable(), // qty actually priced at (bumped to MOQ if flagged)
    lineTotal: z.string().nullable(), // null when the offer carries no price
    moq: z.number().int().nullable(),
    stock: z.number().int().nullable(),
    leadTimeDays: z.number().int().nullable(),
    packaging: z.string().nullable(),
    // Why this is not a real price (out_of_stock / not_found / …). Null means priced.
    reason: z.enum(OFFER_REASONS).nullable(),
    isForwarded: z.boolean(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('CsQuoteOffer');

export type CsQuoteOffer = z.infer<typeof csQuoteOfferSchema>;

/** One BOM line as the quoting vendor sees it: what to price, plus this org's own offers and its
 *  current forwarded pick. Other vendors' prices are never included (docs/20 §11 case 28). */
export const csQuotableLineSchema = z
  .object({
    lineId: z.string().uuid(),
    position: z.number().int(),
    mpn: z.string(),
    manufacturer: z.string().nullable(),
    description: z.string().nullable(),
    designatorHint: z.string().nullable(),
    quantity: z.number().int(), // per board, as the BOM states it
    orderQuantity: z.number().int(), // quantity × the project's board count — what to price
    enrichmentStatus: z.enum(ENRICHMENT_STATUSES),
    forwardedOfferId: z.string().uuid().nullable(),
    // True once the customer has accepted THIS org's forward for the line: it is now a
    // commitment, so the offer behind it can no longer be edited or withdrawn (docs/20 §4.6).
    isAccepted: z.boolean(),
    myOffers: z.array(csQuoteOfferSchema),
  })
  .openapi('CsQuotableLine');

export type CsQuotableLine = z.infer<typeof csQuotableLineSchema>;

/** The vendor's quoting grid for a project: every line it may price, with its own offers. */
export const csQuoteListSchema = z
  .object({
    projectId: z.string().uuid(),
    lineCount: z.number().int(),
    lines: z.array(csQuotableLineSchema),
  })
  .openapi('CsQuoteList');

export type CsQuoteList = z.infer<typeof csQuoteListSchema>;

/** A line the write could not touch, and why — reported rather than thrown, so one locked line
 *  out of a hundred does not reject the whole call. */
export const csSkippedLineSchema = z
  .object({
    lineId: z.string().uuid(),
    reason: z.enum(['ACCEPTED_LOCKED', 'LINE_NOT_FOUND', 'OFFER_NOT_FOUND']),
  })
  .openapi('CsSkippedLine');

/** Result of the bulk quote write: the stored rows, and any line the write could not touch.
 *
 *  There is deliberately no created-vs-updated split. An upsert cannot report which it did without
 *  an extra read before the write, and the answer restates what the caller just submitted — the
 *  vendor knows which lines they typed into. `skipped` is the field that carries information they
 *  did not already have. */
export const addCsQuotesResultSchema = z
  .object({
    offers: z.array(csQuoteOfferSchema),
    skipped: z.array(csSkippedLineSchema),
  })
  .openapi('AddCsQuotesResult');

export type AddCsQuotesResult = z.infer<typeof addCsQuotesResultSchema>;

/** A forwarded pick, as written. Keyed by `selectionId` — the id the customer accepts. */
export const csOrgSelectionSchema = z
  .object({
    selectionId: z.string().uuid(),
    lineId: z.string().uuid(),
    offerId: z.string().uuid().nullable(), // null = forwarded previously, now withdrawn
  })
  .openapi('CsOrgSelection');

/** Result of the bulk forward. `recipientStatus` is recomputed from the org's remaining forwards,
 *  not from the request: withdrawing 10 of 60 lines leaves the vendor `submitted`. */
export const setCsForwardedOffersResultSchema = z
  .object({
    forwarded: z.number().int(),
    withdrawn: z.number().int(),
    skipped: z.array(csSkippedLineSchema),
    recipientStatus: z.enum(['submitted', 'pending']),
    selections: z.array(csOrgSelectionSchema),
  })
  .openapi('SetCsForwardedOffersResult');

export type SetCsForwardedOffersResult = z.infer<typeof setCsForwardedOffersResultSchema>;
