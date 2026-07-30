import createError from 'http-errors';
import type { DbClient } from '../../db/client.js';
import { VECTOR_DIMENSIONS, toVectorLiteral } from '../../shared/pgvector.js';

/**
 * Tariff-code retrieval for an MPN, against the `hsn_import_rules` catalogue
 * (`src/db/schema/hsn.ts`, loaded by `npm run db:seed-hsn`).
 *
 * The table is a global reference set with no `org_id` — the tariff line for a
 * part is the same fact for every tenant — so these reads are deliberately
 * unscoped, unlike anything touching tenant data.
 *
 * This layer returns RAW retrieval signals, never a ranking: fusion weights, the
 * exclusion penalty, the margin and the rules layer are business rules and belong
 * in the service. What it does do is compute the true cosine for EVERY candidate,
 * including ones only the lexical half found — a lexical-only hit is frequently a
 * homonym ("SMA female JACK" against hoists and jacks), and scoring it 0 on the
 * dense side lets it outrank a genuine semantic match.
 */

/** One retrieval candidate: the tariff line plus both halves' raw signals. */
export interface HsnCandidateRow {
  hsnCode: string;
  /** Composed tariff line: heading > subheading > leaf. */
  description: string;
  /** Terms that DISQUALIFY this code; the service subtracts for each one hit. */
  exclusions: string[];
  /** Cosine similarity in [-1,1]. Absolute and comparable across queries. */
  cosine: number;
  /** `ts_rank_cd`, unnormalised — query-relative, so it only means anything
   *  next to the other candidates for the same query. */
  lexicalRank: number;
  inDense: boolean;
  inLexical: boolean;
  // Duty, from CBIC 2025-26. `numeric` columns arrive as strings from `pg`;
  // they are converted above this layer, where the response shape is decided.
  bcdPercent: string | null;
  /** Percentage POINTS of assessable value, NOT a rate: 3.0 against a 30% BCD. */
  swsPercent: string | null;
  igstPercent: string | null;
}

/** Candidates taken from each half before the service fuses them. */
const POOL = 30;

// Both halves in one statement, so the dense score for a lexical-only candidate
// costs no extra round trip. `<=>` is cosine DISTANCE, hence `1 - (...)`; the
// vectors are L2-normalised, so that is a true cosine similarity.
//
// `ts_rank_cd` is not BM25 — no IDF, no term saturation, but it does score term
// proximity. Measured against the upstream FTS5 BM25 over the same corpus on 37
// queries: 73% top-1 agreement, and 16/17 vs 14/17 on the labelled subset. So the
// 0.70/0.30 fusion weights carry over without evidence of degradation; they are
// inherited from that tuning rather than re-fitted here.
const SEARCH_SQL = `
  WITH dense AS (
    SELECT hsn_code
      FROM hsn_import_rules
     ORDER BY embedding <=> $1::vector
     LIMIT $3
  ), lexical AS (
    SELECT h.hsn_code, ts_rank_cd(h.search_tsv, q.query) AS lex_rank
      FROM hsn_import_rules h, (
        -- An OR of the query's lexemes, NOT plainto_tsquery: that ANDs every
        -- term, and no tariff line contains all of "cap cer 0.1uf 50v x7r 0603",
        -- so the lexical half returns nothing for real distributor text. Built
        -- from the query's own tsvector so it is stemmed exactly like the
        -- indexed column and stays injection-safe (lexemes, never raw input).
        -- NULLIF guards the empty-tsvector case: ''::tsquery is a syntax error,
        -- while "search_tsv @@ NULL" is simply never true.
        SELECT NULLIF(
                 array_to_string(tsvector_to_array(to_tsvector('english', $2)), ' | '),
                 ''
               )::tsquery AS query
      ) q
     WHERE h.search_tsv @@ q.query
     ORDER BY lex_rank DESC
     LIMIT $3
  ), candidates AS (
    SELECT hsn_code FROM dense
    UNION
    SELECT hsn_code FROM lexical
  )
  SELECT h.hsn_code                       AS "hsnCode",
         h.description,
         h.exclusions,
         1 - (h.embedding <=> $1::vector) AS cosine,
         COALESCE(l.lex_rank, 0)          AS "lexicalRank",
         (d.hsn_code IS NOT NULL)         AS "inDense",
         (l.hsn_code IS NOT NULL)         AS "inLexical",
         h.bcd_percent                    AS "bcdPercent",
         h.sws_percent                    AS "swsPercent",
         h.igst_percent                   AS "igstPercent"
    FROM candidates c
    JOIN hsn_import_rules h ON h.hsn_code = c.hsn_code
    LEFT JOIN dense d   ON d.hsn_code = c.hsn_code
    LEFT JOIN lexical l ON l.hsn_code = c.hsn_code
   ORDER BY cosine DESC
`;

export const createHsnRepository = (db: DbClient) => ({
  /**
   * Candidate tariff lines for one part, from a dense pool and a lexical pool
   * unioned together (see SEARCH_SQL).
   *
   * `text` must be the part's DESCRIPTION. An MPN on its own is an opaque string
   * that carries no signal either half can use, so passing one yields the dense
   * pool's nearest neighbours to noise.
   *
   * `embedding` has to come from the same model the corpus was seeded with —
   * query and document vectors from different models make every similarity
   * meaningless, and nothing downstream can detect it.
   */
  searchCandidates: async (input: {
    embedding: number[];
    text: string;
    poolSize?: number;
  }): Promise<HsnCandidateRow[]> => {
    const { embedding, text, poolSize = POOL } = input;

    if (embedding.length !== VECTOR_DIMENSIONS) {
      throw createError(
        500,
        `HSN search needs a ${VECTOR_DIMENSIONS}-dimension embedding, got ${embedding.length}`,
        { code: 'EMBEDDING_DIMENSION_MISMATCH' },
      );
    }

    return db.query<HsnCandidateRow>(SEARCH_SQL, [
      toVectorLiteral(embedding),
      text,
      poolSize,
    ]);
  },
});

export type HsnRepository = ReturnType<typeof createHsnRepository>;
