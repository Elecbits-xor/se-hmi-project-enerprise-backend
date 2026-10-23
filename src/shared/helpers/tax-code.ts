import { z } from '../zod.js';

/**
 * The tax code a quote line carries — an HSN, SAC or foreign tariff code.
 *
 * It was `z.string().trim().min(1).max(16)` on all four quoting features, which is a length
 * rule where the thing being described is an identifier. `df`, `5hj` and `2` all passed it and
 * are in `bom_quote_offers` now; a code like that is frozen onto the offer, rides onto the order
 * line, and is printed on a purchase order both sides sign.
 *
 * ── What a real code looks like ──
 *
 * Tariff codes are a ladder built in PAIRS of digits — chapter, heading, subheading, tariff
 * item — so the length is always even and never below four:
 *
 *   HSN (India, goods)      4, 6 or 8 digits   every one of the 1,934 seeded rules is 8
 *   SAC (India, services)   6 digits
 *   HTSUS (US)              10 digits          often written 3926.90.9989
 *   EU CN / TARIC           8 or 10 digits
 *
 * Nothing legitimate is 5, 7, 9 or 11 digits long, and nothing contains a letter. A letter
 * means somebody pasted the description — the same conclusion `hsnCodeField` in
 * `inventory.schema.ts` already reached for a material's own HSN, which stays stricter (4/6/8)
 * because a material master code here is always Indian.
 *
 * ── Separators are stripped, not accepted ──
 *
 * The catalogue holds the same US code both ways: 238 components store `3926.90.9989` and 41
 * store `3926909989`. Two shapes of one identifier is what makes a lookup miss, so the dots and
 * spaces come off on the way in and the stored value is always bare digits. That is also why the
 * bound is 10 rather than 12 — twelve characters only ever meant ten digits and two dots.
 */

/** Dots and whitespace are formatting, not part of the code. */
const stripSeparators = (value: string): string => value.replace(/[.\s]/g, '');

/** 4, 6, 8 or 10 digits — the pairs ladder, from chapter to a foreign tariff item. */
const TAX_CODE_PATTERN = /^\d{4}(?:\d{2}){0,3}$/;

const TAX_CODE_MESSAGE =
  'A tax code is 4, 6, 8 or 10 digits (HSN, SAC or tariff code) — digits only';

/**
 * Normalise and validate. Export it rather than the regex so a caller outside a Zod schema
 * (a backfill, an import) reaches the same answer this does.
 */
export const normalizeTaxCode = (value: string): string => stripSeparators(value.trim());

export const isTaxCode = (value: string): boolean =>
  TAX_CODE_PATTERN.test(normalizeTaxCode(value));

/**
 * The field itself. Transforms first, so `3926.90.9989` is accepted and stored as
 * `3926909989`, and the error names what a code is rather than how long it may be.
 */
export const taxCodeField = z
  .string()
  .trim()
  .transform(stripSeparators)
  .refine((value) => TAX_CODE_PATTERN.test(value), TAX_CODE_MESSAGE);
