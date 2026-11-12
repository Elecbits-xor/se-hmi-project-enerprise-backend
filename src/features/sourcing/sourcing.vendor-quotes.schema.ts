import {
  CURRENCIES,
  ENRICHMENT_STATUSES,
  OFFER_REASONS,
} from '../../shared/constants/constants.js';
import { taxCodeField } from '../../shared/helpers/tax-code.js';
import { z } from '../../shared/zod.js';
import { quoteComponentSchema } from './sourcing.schema.js';
// Shared rather than redeclared: a unit is a unit whichever service froze it.
import {
  quotePackagingSnapshotSchema,
  quoteUomSnapshotSchema,
} from '../boxbuild/boxbuild.quotes.schema.js';

/**
 * Sourcing vendor-quoting schemas (mirrors fab.quotes.schema.ts). The shape differs from fab in
 * one way that drives everything else: a fab quote is one price for a whole project, while a
 * sourcing quote is one price per BOM LINE. So the write endpoints take arrays and the forwarding
 * decision is per line, not per project (docs/23 §8).
 *
 * A single line is simply an array of one — the endpoints do not special-case it.
 *
 * ## Why the `.openapi()` ids still say `Cs`
 *
 * The TypeScript names here read `Sourcing…`, but the schema ids deliberately do NOT —
 * `sourcingQuoteOfferSchema` is published as `CsQuoteOffer`, and so on for `CsQuotableLine`,
 * `CsQuoteList`, `CsQuoteEntry`, `CsSkippedLine`, `CsForwardEntry`, `CsOrgSelection`,
 * `AddCsQuotes(Result)`, `SetCsForwardedOffers(Result)` and `UpdateCsQuote`.
 *
 * A schema id is what a client generator turns into a type name, so renaming one renames a type
 * in the frontend's generated code — a breaking change for them in exchange for a tidier word in
 * a document nobody reads by hand. The ids are a published contract; the identifiers in this file
 * are not. Note 77 promises the frontend exactly this, so do not "fix" the mismatch here: the ids
 * move only in a change that is coordinated with them.
 */

/** A price a vendor member enters for one BOM line. `quantity` is the vendor's bid — any whole
 *  number, defaulting to the line's order quantity (per-board qty × the project's board count) —
 *  see the field below. */
/**
 * A rate stated as a percentage, to 2dp — the precision `hsn_import_rules` and the offer columns
 * both carry. Bounded at 100 because a duty rate above par is a typo, not a tariff.
 */
const ratePercent = z.number().min(0).max(100).multipleOf(0.01);

/** A frozen MSL level on an offer. Mirrors the packaging snapshot: id, code, display name. */
export const quoteMslSnapshotSchema = z
  .object({ id: z.string().uuid(), code: z.string(), name: z.string() })
  .openapi('QuoteMslSnapshot');

/**
 * The MCMA a SELLER states for their own line, and the reason this is not just `unitPrice`.
 *
 * A vendor quoting component sourcing is a seller like a vendor quoting fabrication, assembly or
 * box build: the cost is theirs, the uplifts are theirs and the margin is theirs. The only
 * offers that take Elecbits' defaults are the ones with nobody to type them — the DigiKey and
 * Mouser rows the enrichment worker fetches, which are Elecbits' own sourcing.
 *
 * Every uplift is OPTIONAL, and that is what makes it usable: a BOM runs to hundreds of lines,
 * and note 62 rejected prompting for all six of them per line as "needlessly clever". Omit one
 * and it falls back — duty, surcharge and IGST to the part's tariff line in `hsn_import_rules`,
 * margin to the platform's 15%, logistics to zero. State one and it wins.
 *
 * `swsPercent` is POINTS OF ASSESSABLE VALUE (0.75 against a 7.5% BCD), matching the tariff
 * column it displaces. Only component sourcing carries it — fabrication collects anti-dumping
 * duty instead.
 */
export const sourcingQuoteEntrySchema = z
  .object({
    lineId: z.string().uuid(),
    /** What the SELLER pays, per unit, in `currency`. Renamed from `unitPrice`: it is a cost,
     *  and naming a cost like a price is how it came to be published as one. */
    sourcedUnitCost: z.number().positive(),
    currency: z.enum(CURRENCIES),
    // The CIF block, per unit, in the same currency as the cost.
    freight: z.number().nonnegative().optional(),
    insurance: z.number().nonnegative().optional(),
    inland: z.number().nonnegative().optional(),
    // Duty, surcharge and tax. Default to the part's tariff line when omitted.
    basicCustomsDutyPct: ratePercent.optional(),
    swsPercent: ratePercent.optional(),
    /** IGST paid at CUSTOMS. Not billed to the customer — it is reclaimed as input tax credit. */
    igstPercent: ratePercent.optional(),
    /** Output GST on the SALE, in BPS (1800 = 18%) — the same field and unit box build,
     *  assembly and fabrication use, here per line. THIS is what the customer is charged. */
    taxRateBps: z.number().int().min(0).max(10000).optional(),
    /**
     * Markup on the LANDED cost, in bps (1500 = 15%).
     *
     * `.default(0)` and the 1,000,000 ceiling both match box build, assembly and fabrication
     * exactly — a seller is a seller, and the same field should not behave differently depending
     * on which service they are quoting.
     *
     * ZERO WHEN OMITTED, which is the important half. The platform's 15% exists for the
     * DigiKey/Mouser rows nobody types; letting a blank field fall through to it would mark a
     * vendor's price up by 15% they never asked for. Leaving this alone means "quote at cost",
     * the same as everywhere else.
     */
    marginBps: z.number().int().min(0).max(1_000_000).default(0),
    leadTimeDays: z.number().int().nonnegative().optional(),
    moq: z.number().int().positive().optional(),
    /**
     * The quantity the vendor is quoting for — the same field the offer returns as `quantity`.
     * Raise it to quote a full reel against an order for 3,000 pieces; the line total, the vendor
     * totals and checkout all follow it, through `adjustedQty ?? quantity`.
     *
     * Below the order is allowed too: a partial supply, which the customer's grid labels as such
     * so it is not accepted as whole by mistake. Omit it and the order quantity stands. An MOQ
     * above it still raises `adjustedQty`, and flags the offer `qty_bumped_to_moq`.
     */
    quantity: z.number().int().positive().optional(),
    stock: z.number().int().nonnegative().optional(),
    /*
     * What is being supplied, in the same vocabulary the other three services use — ids in,
     * frozen snapshots out.
     *
     * `uomId` is OPTIONAL here where the other three require it, and deliberately so: a BOM runs
     * to hundreds of lines and they are almost all pieces, so requiring it per line would be the
     * per-line prompt note 62 rejected. Omit it and a fetched line's default count unit applies.
     */
    uomId: z.string().uuid().optional(),
    packagingId: z.string().uuid().nullable().optional(),
    /**
     * The moisture sensitivity level, by CODE ('msl-3') — levels are addressed by code
     * everywhere, never by id. Resolved to a frozen snapshot on write; an unknown or withdrawn
     * code stores no MSL rather than refusing the batch. Omitted or null means not stated.
     */
    mslCode: z.string().trim().min(1).max(60).nullable().optional(),
    /** HSN / SAC for this line. Optional: it defaults from the part's classified code. Worth
     *  stating while the classifier returns `default_error` for most parts. */
    taxCode: taxCodeField.nullable().optional(),
    /** What is actually being supplied — for a vendor quoting an ALTERNATE part. */
    description: z.string().trim().max(500).optional(),
  })
  .strict()
  .openapi('CsQuoteEntry');

export type SourcingQuoteEntry = z.infer<typeof sourcingQuoteEntrySchema>;

/** Bulk add/update the caller's own offers. Upsert per (line, member): re-posting a line revises
 *  that member's price rather than failing, which is what makes revising a 100-line BOM usable. */
export const addSourcingQuotesSchema = z
  .object({ quotes: z.array(sourcingQuoteEntrySchema).min(1).max(500) })
  .strict()
  .openapi('AddCsQuotes');

export type AddSourcingQuotesInput = z.infer<typeof addSourcingQuotesSchema>;

/** Edit ONE offer — the offer is named in the path, so `lineId` is not repeated here. This is the
 *  only way an org owner can change a price a different member entered (fab's author-or-owner
 *  rule); the bulk endpoint always writes as the caller. */
export const updateSourcingQuoteSchema = sourcingQuoteEntrySchema
  .omit({ lineId: true })
  .openapi('UpdateCsQuote');

export type UpdateSourcingQuoteInput = z.infer<typeof updateSourcingQuoteSchema>;

/** One line's forwarding decision. `offerId: null` withdraws that line — it does NOT withdraw the
 *  whole quote, which is the meaning it carries in fab. */
export const sourcingForwardEntrySchema = z
  .object({ lineId: z.string().uuid(), offerId: z.string().uuid().nullable() })
  .strict()
  .openapi('CsForwardEntry');

/** Bulk forward / withdraw, one transaction. A vendor with 60 priced lines forwards all 60 at
 *  once: a half-forwarded basket reads to the customer as a complete quote (docs/23 §8). */
export const setSourcingForwardedOffersSchema = z
  .object({ forwards: z.array(sourcingForwardEntrySchema).min(1).max(500) })
  .strict()
  .openapi('SetCsForwardedOffers');

export type SetSourcingForwardedOffersInput = z.infer<
  typeof setSourcingForwardedOffersSchema
>;

/**
 * One offer as the vendor sees it. `lineTotal` is derived (`unitPrice × adjustedQty`), not
 * stored — it is the figure the auto-forward ranks on, so returning it keeps the frontend from
 * recomputing it a different way. `isForwarded` is likewise derived, by comparing against the
 * line's forwarded pick; nothing on the offer row records it.
 */
export const sourcingQuoteOfferSchema = z
  .object({
    id: z.string().uuid(),
    lineId: z.string().uuid(),
    // 'vendor' for a price a member entered; a provider name (digikey/mouser) for a fetched one.
    source: z.string(),
    /**
     * For a mirrored offer, the supplier whose price it re-presents — what Elecbits found on its
     * sourcing copy. Null on a price the caller set themselves.
     *
     * This is the field that tells two offline suppliers apart. `source` cannot: every hand-
     * entered quote mirrors across as 'vendor', so a line with quotes from two of them shows
     * 'vendor' twice and nothing says which is which.
     */
    sourcedFromOrg: z.object({ id: z.string().uuid(), name: z.string() }).nullable(),
    // The author — null for an API-sourced offer (nobody wrote it) or a departed member.
    quotedByMembership: z
      .object({ id: z.string().uuid(), name: z.string().nullable() })
      .nullable(),
    currency: z.string().nullable(),
    // Numeric columns, as stored — strings, so no float rounding in transit.
    //
    // The whole chain is returned, not just the cost, because this is the SELLER's own view of
    // their own line: they typed the uplifts, so they get to see what those made of their cost.
    // The customer's view (`QuoteOffer`) carries `quotedUnitPrice` and nothing else.
    sourcedUnitCost: z.string().nullable(),
    freight: z.string(),
    insurance: z.string(),
    inland: z.string(),
    basicCustomsDutyPct: z.string(),
    /** POINTS of assessable value, not a rate on the duty. */
    swsPercent: z.string(),
    /** Import IGST — paid at customs, never billed. */
    igstPercent: z.string(),
    /** Output GST in bps — charged on `quotedUnitPrice`, this is what the customer pays. */
    taxRateBps: z.number().int(),
    marginBps: z.number().int(),
    /** `sourced + freight + insurance + BCD + SWS + inland`. Null when there is no cost. */
    landedUnitCost: z.string().nullable(),
    /** `landed × (1 + marginBps/10000)` — the only unit figure that crosses to the customer. */
    quotedUnitPrice: z.string().nullable(),
    quantity: z.number().int(), // the order qty this was priced against
    adjustedQty: z.number().int().nullable(), // qty actually priced at (bumped to MOQ if flagged)
    lineTotal: z.string().nullable(), // null when the offer carries no price
    moq: z.number().int().nullable(),
    stock: z.number().int().nullable(),
    leadTimeDays: z.number().int().nullable(),
    uom: quoteUomSnapshotSchema.nullable(),
    packaging: quotePackagingSnapshotSchema.nullable(),
    /** The supplier's own wording, when the price came from a provider. */
    supplierPackaging: z.string().nullable(),
    /** The MSL the seller stated, frozen at save. Null when none was stated. */
    msl: quoteMslSnapshotSchema.nullable(),
    taxCode: z.string().nullable(),
    description: z.string().nullable(),
    // Why this is not a real price (out_of_stock / not_found / …). Null means priced.
    reason: z.enum(OFFER_REASONS).nullable(),
    isForwarded: z.boolean(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('CsQuoteOffer');

export type SourcingQuoteOffer = z.infer<typeof sourcingQuoteOfferSchema>;

/** One BOM line as the quoting vendor sees it: what to price, plus this org's own offers and its
 *  current forwarded pick. Other vendors' prices are never included (docs/23 §9). */
export const sourcingQuotableLineSchema = z
  .object({
    lineId: z.string().uuid(),
    position: z.number().int(),
    // Null on a material line with no part number — show `itemName` instead.
    mpn: z.string().nullable(),
    itemName: z.string().nullable(), // what the item IS, e.g. "Resistor", "COUPLING"
    // What the CUSTOMER asked in — quote in this unit, or say why not. Null means unstated.
    uom: quoteUomSnapshotSchema.nullable(),
    packaging: quotePackagingSnapshotSchema.nullable(),
    /**
     * The CATALOGUE's level for this part — a PREFILL HINT. Not the customer's ask, and not an
     * answer: it is what enrichment resolved from the distributor's own wording onto the
     * component. The form can default to it so a vendor need not retype a value that barely
     * changes; what they submit goes to `mslCode` on their offer and comes back as the offer's
     * own `msl`.
     *
     * Null when the part has no classified level, or the line never resolved to a catalogue part.
     */
    msl: quoteMslSnapshotSchema.nullable(),
    manufacturer: z.string().nullable(),
    // The catalogue part — image, datasheet, RoHS, lifecycle — the same object the customer's
    // quotations carry. Null until the line resolves to a catalogue part.
    component: quoteComponentSchema.nullable(),
    description: z.string().nullable(),
    designatorHint: z.string().nullable(),
    quantity: z.number().int(), // per board, as the BOM states it
    boardsCount: z.number().int(), // the project's board count; 1 where the BOM is not per board
    orderQuantity: z.number().int(), // quantity × the project's board count — what to price
    enrichmentStatus: z.enum(ENRICHMENT_STATUSES),
    forwardedOfferId: z.string().uuid().nullable(),
    // True once the customer has accepted THIS org's forward for the line: it is now a
    // commitment, so the offer behind it can no longer be edited or withdrawn (docs/23 §10).
    isAccepted: z.boolean(),
    myOffers: z.array(sourcingQuoteOfferSchema),
  })
  .openapi('CsQuotableLine');

export type SourcingQuotableLine = z.infer<typeof sourcingQuotableLineSchema>;

/** The vendor's quoting grid for a project: every line it may price, with its own offers. */
export const sourcingQuoteListSchema = z
  .object({
    projectId: z.string().uuid(),
    lineCount: z.number().int(),
    lines: z.array(sourcingQuotableLineSchema),
  })
  .openapi('CsQuoteList');

export type SourcingQuoteList = z.infer<typeof sourcingQuoteListSchema>;

/** A line the write could not touch, and why — reported rather than thrown, so one locked line
 *  out of a hundred does not reject the whole call. */
export const sourcingSkippedLineSchema = z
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
export const addSourcingQuotesResultSchema = z
  .object({
    offers: z.array(sourcingQuoteOfferSchema),
    skipped: z.array(sourcingSkippedLineSchema),
  })
  .openapi('AddCsQuotesResult');

export type AddSourcingQuotesResult = z.infer<typeof addSourcingQuotesResultSchema>;

/** A forwarded pick, as written. Keyed by `selectionId` — the id the customer accepts. */
export const sourcingOrgSelectionSchema = z
  .object({
    selectionId: z.string().uuid(),
    lineId: z.string().uuid(),
    offerId: z.string().uuid().nullable(), // null = forwarded previously, now withdrawn
  })
  .openapi('CsOrgSelection');

/** Result of the bulk forward. `recipientStatus` is recomputed from the org's remaining forwards,
 *  not from the request: withdrawing 10 of 60 lines leaves the vendor `submitted`. */
export const setSourcingForwardedOffersResultSchema = z
  .object({
    forwarded: z.number().int(),
    withdrawn: z.number().int(),
    skipped: z.array(sourcingSkippedLineSchema),
    recipientStatus: z.enum(['submitted', 'pending']),
    selections: z.array(sourcingOrgSelectionSchema),
  })
  .openapi('SetCsForwardedOffersResult');

export type SetSourcingForwardedOffersResult = z.infer<
  typeof setSourcingForwardedOffersResultSchema
>;
