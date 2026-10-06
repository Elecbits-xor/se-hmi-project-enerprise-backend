import type { OfferReason } from '../../shared/constants/constants.js';

/**
 * Which of elecbits' own frozen offers gets forwarded to the customer for one BOM line.
 *
 * Enrichment freezes one offer per distributor, all owned by elecbits (the default vendor), but
 * `bom_quote_org_selections` allows an org exactly one forward per line — so a rule has to pick.
 * Pure and dependency-free on purpose: this is the one piece of the auto-forward that decides
 * money, and it must be testable without a database. See docs/23 §3 for why each key is here.
 */

/** The fields the rule ranks on — the subset of a frozen offer row it actually reads. */
export interface RankableOffer {
  id: string;
  source: string;
  reason: OfferReason | null;
  currency: string | null;
  /** The QUOTED unit — numeric column, so a string from the driver. Ranking is done on what the
   *  customer pays, not on what we pay: the forward is the cell they compare, so the cheapest
   *  offer has to be the cheapest one FOR THEM. The two agree today, because every offer on a
   *  line shares its component and therefore its duty and margin — but that is a property of
   *  today's defaults, not a rule, and per-source margins would silently invert the ranking. */
  quotedUnitPrice: string | null;
  quantity: number;
  adjustedQty: number | null;
  leadTimeDays: number | null;
  stock: number | null;
  moq: number | null;
}

/**
 * What the line actually costs at this offer, not what one piece costs. MOQ makes the two
 * diverge: a cheaper unit price behind a 5,000-piece minimum loses to a dearer one that fits the
 * quantity being bought. `adjustedQty` is already the qty the offer was priced at (bumped to MOQ
 * where that happened), so it is the honest basis.
 */
const lineTotal = (offer: RankableOffer): number =>
  Number(offer.quotedUnitPrice) * (offer.adjustedQty ?? offer.quantity);

// An unknown lead time is not a fast one — rank nulls last rather than treating them as zero.
const leadRank = (offer: RankableOffer): number =>
  offer.leadTimeDays ?? Number.POSITIVE_INFINITY;

// Mirrors `stockRank` in component-sourcing.variation.ts: known stock outranks unknown, so we
// prefer what can be confirmed. Two comparison rules that disagreed about what "better" means
// would pick a packaging variation by one standard and a supplier by another.
const stockRank = (offer: RankableOffer): number => offer.stock ?? -1;

// An unreported minimum is a minimum of one — the same default the variation selector applies.
const moqRank = (offer: RankableOffer): number => offer.moq ?? 1;

/**
 * The best offer to forward, or undefined when there is nothing safe to pick.
 *
 * Undefined in two cases, both deliberate:
 *  - no offer carries a price (every one has a `reason`), so there is nothing to forward;
 *  - the priced offers disagree on currency. Ranking across currencies would mean converting on
 *    the hardcoded FX rate (docs/23 §12) and silently forwarding the wrong supplier. An empty
 *    cell the customer can see beats a confident wrong answer.
 */
export const pickBestOffer = (offers: RankableOffer[]): RankableOffer | undefined => {
  const priced = offers.filter(
    (offer) => offer.reason === null && offer.quotedUnitPrice !== null,
  );
  if (priced.length === 0) return undefined;

  const currencies = new Set(priced.map((offer) => offer.currency));
  if (currencies.size > 1) return undefined;

  return priced.reduce((best, offer) => {
    const offerTotal = lineTotal(offer);
    const bestTotal = lineTotal(best);
    if (offerTotal !== bestTotal) return offerTotal < bestTotal ? offer : best;

    const offerLead = leadRank(offer);
    const bestLead = leadRank(best);
    if (offerLead !== bestLead) return offerLead < bestLead ? offer : best;

    const offerStock = stockRank(offer);
    const bestStock = stockRank(best);
    if (offerStock !== bestStock) return offerStock > bestStock ? offer : best;

    const offerMoq = moqRank(offer);
    const bestMoq = moqRank(best);
    if (offerMoq !== bestMoq) return offerMoq < bestMoq ? offer : best;

    // Everything above can tie. Without a deterministic last key the winner would depend on row
    // order, so a re-freeze could reshuffle which supplier is forwarded while no price changed.
    // Alphabetical is arbitrary but stable, which is the property that matters.
    if (offer.source !== best.source) return offer.source < best.source ? offer : best;

    // `source` is not always a discriminator. On elecbits' copy it separates digikey from
    // mouser, but every MIRROR on a customer's line says 'offline_vendor' — so ranking two of
    // those would fall through with nothing left to compare, and the winner would be whichever
    // row the query returned first. The id is arbitrary in the same way the alphabet is, and
    // unique, which is what makes the result repeatable.
    return offer.id < best.id ? offer : best;
  });
};
