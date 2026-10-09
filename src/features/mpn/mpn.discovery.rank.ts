import type { CandidateEvidence, ExtractedCandidate } from './mpn.discovery.extract.js';

/**
 * Pure scoring for mined MPN candidates. There is no verification step in this
 * pipeline — a candidate is never checked against a catalog or re-confirmed by a
 * second, targeted search — so the score is the ONLY signal returned, and it is
 * entirely a measure of corroboration across the search results already in
 * hand: how many independent, trustworthy places named this exact token, and
 * how prominently. It is not a claim that the part exists.
 *
 * The weights are a starting point, tuned by hand against distributor result
 * shapes. They are code constants, not config: expect to move them once there is
 * a labelled sample of real BOM descriptions to measure precision@5 against.
 */

export type Confidence = 'high' | 'medium' | 'low';

export interface RankedCandidate extends ExtractedCandidate {
  score: number;
  confidence: Confidence;
}

/**
 * Every candidate already comes from a trusted product-page title (see
 * mpn.discovery.extract.ts), so these weights only order candidates that all
 * cleared that bar; a title hit is no longer a bonus because it is the entry
 * requirement.
 */
const WEIGHT = {
  /** A distributor product URL names the same part — a URL structurally names
   *  one product, so it is the strongest corroboration. */
  urlOrigin: 4,
  /** Per distinct host carrying the candidate, capped at `maxHosts` — repeats on
   *  one site aren't independent evidence, but the same token turning up on
   *  several unrelated sites is. */
  perHost: 2,
  maxHosts: 3,
  /** The part appears on a manufacturer's own domain, not just a reseller. */
  manufacturerHost: 1,
} as const;

/** Score thresholds used only to bucket the score into a confidence label. */
const HIGH_SCORE = 10;
const MEDIUM_SCORE = 6;

/**
 * Score one candidate from its evidence alone. Every term is an additive flat
 * bonus (the per-host term is the only one that accumulates, and only up to
 * `maxHosts`), so one strong signal — a URL hit — can't be drowned out by
 * several weak ones, and a candidate can't inflate its score by repeating on
 * one page.
 */
export const scoreCandidate = (evidence: CandidateEvidence[]): number => {
  const hosts = new Set(evidence.map((e) => e.host));
  let score = 0;

  if (evidence.some((e) => e.origin === 'url')) score += WEIGHT.urlOrigin;
  score += Math.min(hosts.size, WEIGHT.maxHosts) * WEIGHT.perHost;
  if (evidence.some((e) => e.domainClass === 'manufacturer')) {
    score += WEIGHT.manufacturerHost;
  }

  return score;
};

/** Confidence tier from the score alone — a label on how corroborated the
 *  candidate is, not on whether it has been confirmed to exist. */
export const confidenceOf = (score: number): Confidence => {
  if (score >= HIGH_SCORE) return 'high';
  return score >= MEDIUM_SCORE ? 'medium' : 'low';
};

/** Sort descending by score, breaking ties on the MPN for a stable response. */
export const byScoreDesc = (a: RankedCandidate, b: RankedCandidate): number =>
  b.score - a.score || a.mpn.localeCompare(b.mpn);
