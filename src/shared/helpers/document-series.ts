/**
 * The series a document number is stamped with — the middle part of `PO-2026-27-00023`.
 *
 * ONE definition per kind of year, deliberately. Several counters across the system stamp a year
 * into a number, they are allocated by different features in different planes, and a PO landing in
 * one series while its own PI lands in another is a mismatch nobody notices until an auditor lines
 * the two documents up.
 *
 * Which of the two a new counter takes is decided by what the document IS, not by preference —
 * see `docs/00-rules.md` §8. In short: a document that belongs to a set of books takes
 * `financialYear`; an operational record that merely happens in a year takes `documentYear`.
 */

/**
 * India financial year for a date, e.g. Aug 2026 -> "2026-27". The year turns on 1 April.
 *
 * **What every COMMERCIAL document an organization issues is numbered with** — the PO and the PI
 * today. The question asked of such a number is "all POs of FY 2026-27", for a filing, a return or
 * an audit, and a series that restarts in April is what answers it in one query. A calendar series
 * would split one financial year's documents across two series, neither of them complete.
 *
 * It lived as three byte-identical copies in `orders.util.ts`, `payment.util.ts` and
 * `po-pi.util.ts`, each commented with why it was cheaper to repeat than to depend on another
 * feature's util module — true, and the reason this file is under `shared/` instead: no plane
 * depends on another to read it.
 *
 * The boundary is LOCAL time, so it turns at midnight on 1 April where the business is, which is
 * the whole point of an Indian financial year. It was `getUTCMonth()` in all three originals,
 * which put anything issued in India between 00:00 and 05:30 IST on 1 April into the PREVIOUS
 * financial year — 5.5 hours of wrong books, once a year, on the one document class where the
 * series exists to be right about exactly that. Corrected when PO and PI were moved onto this
 * function.
 *
 * Numbers already issued are stored text and do not recompute, so nothing in circulation moves;
 * what changes is which series a FUTURE allocation lands in, in those 5.5 hours. That applies to
 * ORD and SHP too — they take their series from here and keep the older printed shape
 * (`ORD/2026-27/0035`), so the correction reaches them as well.
 */
export const financialYear = (d: Date): string => {
  const y = d.getFullYear();
  const start = d.getMonth() >= 3 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
};

/**
 * The calendar year a record belongs to, as the series string: `2026`.
 *
 * **What an OPERATIONAL record is numbered with** — `NCR-2026-00021`, `CAPA-2026-00008`,
 * `DISC-2026-00012`. A non-conformance is not an accounting event: nobody closes a set of books on
 * it, and "this year's NCRs" means the calendar year to everyone who asks. Forcing a financial
 * year onto these would make the series answer a question nobody puts to it.
 *
 * Local time, matching `new Date().getFullYear()` as those three counters have always computed it.
 * They are not repointed here and deliberately have no caller yet: each stores the year as an
 * INTEGER in its own `year` column rather than as a series string, so routing them through this
 * would be a column change, not a refactor. This is the definition a NEW calendar-year counter
 * takes, so the next one does not invent a fourth copy of the same line.
 */
export const documentYear = (d: Date): string => String(d.getFullYear());

/**
 * The series value stored for a counter that does NOT restart.
 *
 * `org_code_sequences` keys on `(org_id, kind, series)` for every kind, because one counter shape
 * is easier to reason about than two. A bin, though, does not belong to a year at all: BIN-000412
 * is numbered once and keeps its number for as long as the shelf exists. Those kinds store this
 * empty string, which reads in the table as "one series, for ever" and is a value rather than a
 * null so the primary key stays simple.
 */
export const NO_SERIES = '';
