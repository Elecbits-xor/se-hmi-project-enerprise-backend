import { sql } from 'drizzle-orm';
import {
  char,
  customType,
  index,
  numeric,
  pgTable,
  text,
  timestamp,
  vector,
} from 'drizzle-orm/pg-core';

/**
 * The Indian HSN tariff catalogue — the closed set of codes a part can be
 * classified into, plus what the hybrid search needs to reach the right row and
 * the duty payable once it has.
 *
 * GLOBAL, no `org_id`: the tariff line for a part is the same fact for every
 * tenant, so reads against this table are deliberately unscoped.
 *
 * Loaded by `npm run db:seed-hsn` from a build artifact (`data/hsn-seed.json.gz`)
 * produced by the classifier corpus pipeline — the vectors ship with the file
 * rather than being generated per environment, because re-embedding would both
 * cost ~1,900 Bedrock calls and silently produce a different vector space if the
 * configured model ever changed.
 */

/** Postgres full-text search vector. No native Drizzle type; only ever read
 *  through raw SQL operators (`@@`, `ts_rank_cd`), so the driver shape is text. */
const tsvector = customType<{ data: string; driverData: string }>({
  dataType: () => 'tsvector',
});

export const hsnImportRules = pgTable(
  'hsn_import_rules',
  {
    // The tariff code is the natural key: externally assigned, stable and already
    // unique, so a surrogate uuid would only add a join.
    hsnCode: char('hsn_code', { length: 8 }).primaryKey(),

    // Composed as heading > subheading > leaf. The leaf alone is frequently
    // meaningless — three codes under heading 8533 read only "POTENTIOMETERS",
    // and what separates them sits on the parent line.
    description: text('description').notNull(),

    // What the vector actually encodes: the description plus ~13,600 mined and
    // generated commercial terms. Tariff wording and distributor wording share
    // almost no tokens ("OTHR FXD CAPACITORS,CERAMIC DIELECTRIC,MULTILAYER" vs
    // "CAP CER 0.1UF X7R 0603"), so that vocabulary is what makes either half of
    // the search reach the right row.
    /*
     * NULLABLE, which they were not.
     *
     * A row in this table answers two different questions, and only one of them needs a vector:
     *
     *   "what duty does code 85044030 attract?"      -> the rate columns below, keyed by code
     *   "which code does 'CAP CER 0.1UF X7R' mean?"  -> the hybrid search, which needs both
     *
     * MCMA only ever asks the first, because a component already carries a classified
     * `hsn_code`. So the tariff rates can be seeded on their own, from a rates file, without the
     * ~1,900 Bedrock calls that producing the vectors costs — and the demo database can price an
     * import correctly while the classifier corpus is not loaded.
     *
     * A row without a vector is reachable BY CODE and invisible TO SEARCH, which is exactly the
     * right failure: duty is computed from a code someone already assigned, and classification
     * simply will not offer a row it cannot embed.
     */
    embedText: text('embed_text'),
    embedding: vector('embedding', { dimensions: 1024 }),

    // Terms that DISQUALIFY a code, applied as a scoring penalty at query time.
    // Deliberately absent from search_tsv: indexing "multilayer" as an exclusion
    // on the single-layer code would produce the very match it exists to prevent.
    exclusions: text('exclusions').array().notNull().default([]),

    // Import duty, from CBIC's CUSTADA-IGST 2025-26 schedule. numeric rather
    // than float: these are financial values.
    bcdPercent: numeric('bcd_percent', { precision: 6, scale: 2 }), // effective rate: notified where one applies

    /*
     * The social welfare surcharge, as percentage POINTS OF ASSESSABLE VALUE — not a rate on
     * the duty. 0.75 against a 7.5% BCD, 1.50 against 15%.
     *
     * It is usually 10% of the BCD, and it is tempting to treat it as exactly that. Do not:
     * **49 of the 1,934 tariff lines do not follow the rule.** Some are exempt (SWS 0.00 against
     * a 7.5%, 15% or 20% BCD), others sit at 13.33%, 20%, 26.67% or 30% of the duty. Three carry
     * an SWS with a ZERO BCD, which a rate-on-duty cannot express at all.
     *
     * So the points value is the authoritative figure and the one to compute from:
     *
     *     sws amount = sws_percent% × assessable value
     *
     * NOT `10% × bcd amount`, which would be wrong on those 49 lines and undefined on 3 of them.
     */
    swsPercent: numeric('sws_percent', { precision: 6, scale: 2 }),
    // IGST on the import — the tax component sourcing's checkout currently snapshots as 0.
    igstPercent: numeric('igst_percent', { precision: 6, scale: 2 }),

    // Lexical half of the hybrid search. Generated, so it can never drift from
    // embed_text the way a trigger-maintained column can.
    searchTsv: tsvector('search_tsv').generatedAlwaysAs(
      sql`to_tsvector('english', "embed_text")`,
    ),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_hsn_search').using('gin', t.searchTsv),
    // The rules layer resolves a code's family constantly; chapter/heading/
    // subheading are all prefixes of hsn_code, so they are derived rather than
    // stored as duplicate columns.
    index('idx_hsn_heading').on(sql`substr(${t.hsnCode}, 1, 4)`),
    // No ANN index on `embedding` on purpose. At ~1,900 rows an exact scan is
    // about a millisecond, and HNSW would add build cost and approximation error
    // for no measurable gain. Add one only if this grows toward the full
    // ~12,500-line tariff.
  ],
);

export type HsnRow = typeof hsnImportRules.$inferSelect;
