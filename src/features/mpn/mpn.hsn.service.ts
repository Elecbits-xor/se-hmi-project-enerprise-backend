import createError from 'http-errors';
import { logger } from '../../config/logger.js';
import { expandShorthand } from './mpn.hsn.expand.js';
import type { HsnCandidateRow, HsnRepository } from './mpn.hsn.repository.js';

/**
 * HSN tariff classification for a part description.
 *
 * Three signals combine, because each fails differently:
 *
 *   dense cosine  handles paraphrase ("buck converter" -> "static converters")
 *                 but collapses siblings that differ by one word. Absolute and
 *                 comparable across queries, so it carries the confidence number.
 *   lexical rank  catches exact jargon ("X7R", "0402", "wirewound") the vector
 *                 blurs, but is query-relative — it only reorders.
 *   exclusions    corpus-declared disqualifying terms, subtracted. 85322300
 *                 (single layer) lists "multilayer" precisely so an MLCC query
 *                 pushes it down.
 *
 * Fusion is by weighted score rather than RRF: RRF discards magnitude by design,
 * which leaves nothing to threshold on and makes abstention impossible.
 *
 * NOT yet ported from the reference implementation: the deterministic rules layer
 * (family preferences, homonym guards, the <1 W transistor threshold). It encodes
 * tariff policy — including one rule its authors flag as needing a customs ruling
 * rather than more regex — so it wants a decision, not a translation.
 */

/** Dense outweighs lexical: the lexical half produced every homonym failure
 *  observed upstream ("SMA female JACK" -> hoists and jacks). */
const WEIGHT_DENSE = 0.7;
const WEIGHT_LEXICAL = 0.3;

/** Subtracted per disqualifying term found in the query, capped at two so a
 *  long description can't bury an otherwise-correct code. */
const EXCLUSION_PENALTY = 0.15;
const MAX_EXCLUSION_HITS = 2;

/**
 * Confidence bands, from the measured top-1 cosine distribution over a 100-part
 * sample upstream (p10=0.17, p50=0.30, p90=0.46). These RANK parts by
 * trustworthiness; they are not calibrated probabilities of being correct, and
 * cannot be until there are bills of entry to score against.
 */
const HIGH_COSINE = 0.35;
const LOW_COSINE = 0.25;
/** Below this gap the top two are effectively indistinguishable. */
const AMBIGUOUS_MARGIN = 0.02;

const DEFAULT_TOP_K = 5;

/**
 * Width of every vector in this corpus. The seeded embeddings are 1024-d Titan
 * V2 output, and a query embedded at any other width — or by any other model —
 * makes every similarity meaningless with nothing downstream able to detect it.
 * So it is stated here, where the corpus is known, and passed down.
 */
export const EMBEDDING_DIMENSIONS = 1024;

export type HsnConfidence = 'high' | 'medium' | 'low';

export interface HsnCandidate {
  hsnCode: string;
  description: string;
  /** Fused score: the ranking number. Only meaningful against its siblings. */
  score: number;
  /** Raw cosine against the enriched tariff text — the confidence signal. */
  similarity: number;
  matchedBy: 'dense' | 'lexical' | 'both';
  excludedBy: string[];
}

/**
 * The duty components as CBIC publishes them. No total is returned: the parts do
 * not add up (SWS is charged on the BCD amount, IGST on value + BCD + SWS), so a
 * caller that needs the landed figure has to compound them deliberately rather
 * than sum a number handed to it.
 */
export interface HsnDuty {
  /** Effective BCD — the notification rate where one applies, else statutory. */
  bcdPercent: number | null;
  /** Percentage POINTS of assessable value, NOT a rate: 3.0 against a 30% BCD. */
  swsPercent: number | null;
  igstPercent: number | null;
}

export interface HsnClassification {
  hsnCode: string | null;
  confidence: HsnConfidence;
  needsReview: boolean;
  reviewReason: string | null;
  /** Score gap to the runner-up. Small means a near-tie, however high the score. */
  margin: number;
  duty: HsnDuty | null;
  candidates: HsnCandidate[];
}

/** `numeric` arrives from `pg` as a string; null stays null. */
const toNumber = (value: string | null): number | null =>
  value === null ? null : Number(value);

const round = (value: number, places = 5): number => Number(value.toFixed(places));

/** Collapse punctuation to single spaces and pad the ends, so a whole-word
 *  `includes(' term ')` can't be defeated by a comma or a hyphen. */
const forWordMatch = (text: string): string =>
  ` ${text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()} `;

const matchedBy = (row: HsnCandidateRow): HsnCandidate['matchedBy'] =>
  row.inDense && row.inLexical ? 'both' : row.inDense ? 'dense' : 'lexical';

export const createHsnService = (deps: {
  repo: HsnRepository;
  embed: (text: string, dimensions: number) => Promise<number[]>;
}) => {
  const { repo, embed } = deps;

  /**
   * Classify one part description into a tariff code.
   *
   * Pass the DESCRIPTION, not the MPN: an MPN is an opaque string carrying no
   * signal either retriever can use, so classifying on one yields confident
   * nonsense rather than an honest abstention.
   */
  const classify = async (input: {
    description: string;
    topK?: number;
  }): Promise<HsnClassification> => {
    const { description, topK = DEFAULT_TOP_K } = input;
    if (!description.trim()) {
      throw createError(400, 'A description is required to classify a part', {
        code: 'HSN_DESCRIPTION_REQUIRED',
      });
    }

    // Shorthand expansion feeds the lexical half only — the embedding already
    // bridges "ALUM" -> "aluminium electrolytic", and padding its input with
    // guessed words dilutes the vector.
    const lexicalQuery = expandShorthand(description);
    const embedding = await embed(description, EMBEDDING_DIMENSIONS);
    if (embedding.length !== EMBEDDING_DIMENSIONS) {
      throw createError(
        500,
        `HSN search needs a ${EMBEDDING_DIMENSIONS}-dimension embedding, got ${embedding.length}`,
        { code: 'EMBEDDING_DIMENSION_MISMATCH' },
      );
    }

    const rows = await repo.searchCandidates({ embedding, text: lexicalQuery });
    if (rows.length === 0) {
      return {
        hsnCode: null,
        confidence: 'low',
        needsReview: true,
        reviewReason: 'no tariff line matched this description',
        margin: 0,
        duty: null,
        candidates: [],
      };
    }

    // Lexical rank is unbounded and query-dependent, so it is rescaled within
    // this query's own result set. Dense is deliberately NOT rescaled: its
    // absolute value is the only cross-query-comparable number available.
    const bestLexical = Math.max(...rows.map((r) => r.lexicalRank), 0);

    // Exclusions are matched against the ORIGINAL description, not the expanded
    // one: an expansion is a guess, and letting a guessed word trigger a penalty
    // would dock a code for a term the user never wrote.
    const haystack = forWordMatch(description);

    const scored = rows.map((row) => {
      const lexical = bestLexical > 0 ? row.lexicalRank / bestLexical : 0;
      const excludedBy = row.exclusions.filter((term) =>
        haystack.includes(forWordMatch(term)),
      );
      const penalty = EXCLUSION_PENALTY * Math.min(excludedBy.length, MAX_EXCLUSION_HITS);

      return {
        row,
        candidate: {
          hsnCode: row.hsnCode,
          description: row.description,
          score: round(WEIGHT_DENSE * row.cosine + WEIGHT_LEXICAL * lexical - penalty),
          similarity: round(row.cosine, 4),
          matchedBy: matchedBy(row),
          excludedBy,
        } satisfies HsnCandidate,
      };
    });

    scored.sort((a, b) => b.candidate.score - a.candidate.score);

    const [winner, runnerUp] = scored;
    // A lone candidate is the least-evidenced case, not the most: give it a zero
    // margin so it reads as a near-tie rather than a clear win.
    const margin = runnerUp
      ? round(winner.candidate.score - runnerUp.candidate.score)
      : 0;

    const { confidence, needsReview, reviewReason } = band(
      winner.candidate.similarity,
      margin,
    );

    logger.debug(
      {
        hsnCode: winner.candidate.hsnCode,
        similarity: winner.candidate.similarity,
        margin,
        confidence,
        candidates: rows.length,
      },
      'HSN classified',
    );

    return {
      hsnCode: winner.candidate.hsnCode,
      confidence,
      needsReview,
      reviewReason,
      margin,
      duty: {
        bcdPercent: toNumber(winner.row.bcdPercent),
        swsPercent: toNumber(winner.row.swsPercent),
        igstPercent: toNumber(winner.row.igstPercent),
      },
      candidates: scored.slice(0, topK).map((s) => s.candidate),
    };
  };

  return { classify };
};

export type HsnService = ReturnType<typeof createHsnService>;

/**
 * Confidence band, plus whether a human should look at it. Both inputs are
 * needed: a high similarity that barely beats its sibling is not a confident
 * answer, and a wide margin over a set of poor matches is not either.
 */
const band = (
  similarity: number,
  margin: number,
): { confidence: HsnConfidence; needsReview: boolean; reviewReason: string | null } => {
  if (margin < AMBIGUOUS_MARGIN) {
    return {
      confidence: 'low',
      needsReview: true,
      reviewReason: `near-tie with the next candidate (margin ${margin.toFixed(4)})`,
    };
  }
  if (similarity < LOW_COSINE) {
    return {
      confidence: 'low',
      needsReview: true,
      reviewReason: `weak match (similarity ${similarity.toFixed(3)}) - no tariff line closely describes this part`,
    };
  }
  if (similarity < HIGH_COSINE) {
    return { confidence: 'medium', needsReview: false, reviewReason: null };
  }
  return { confidence: 'high', needsReview: false, reviewReason: null };
};
