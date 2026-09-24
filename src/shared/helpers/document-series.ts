/**
 * The series a document number is stamped with — the middle part of `PO-2026-00023`.
 *
 * ONE definition per kind of year, deliberately. Several counters across the system stamp a year
 * into a number, they are allocated by different features in different planes, and a PO landing in
 * one year while its own PI lands in another is a mismatch nobody notices until an auditor lines
 * the two documents up.
 *
 * **The house rule for any NEW numbered document is `documentYear` — the calendar year.** See
 * `docs/00-rules.md` §8. `financialYear` below is the older convention, still carried by the
 * series that already print it, and is not what a new counter should reach for.
 *
 * Shared code, not an HTTP helper, so it is its own module rather than another export from
 * `helpers.ts` — nothing here should have to import express to learn what year it is.
 */

/**
 * The calendar year a document belongs to, as the series string: `2026`.
 *
 * This is what every org-numbered document uses — `PO-2026-00023`, `PI-2026-00007`,
 * `NCR-2026-00021`, `CAPA-2026-00008`, `DISC-2026-00012` — so one year means one thing across
 * the whole system and a reader never has to ask which convention a given prefix follows.
 *
 * Local time, not UTC, matching `new Date().getFullYear()` as the NCR, CAPA and discrepancy
 * counters have always computed it. The boundary is midnight on 1 January in the server's zone.
 */
export const documentYear = (d: Date): string => String(d.getFullYear());

/**
 * India financial year for a date, e.g. Aug 2026 -> "2026-27" (FY starts in April).
 *
 * **Not for new counters** — see `documentYear`. This is what `ORD/2026-27/0035` and
 * `SHP/2026-27/0035` are numbered with, and until those series are reshaped it has to keep
 * producing exactly the string they already contain.
 *
 * It lived as three byte-identical copies in `orders.util.ts`, `payment.util.ts` and
 * `po-pi.util.ts`, each commented with why it was cheaper to repeat than to depend on another
 * feature's util module — true, and the reason this file is under `shared/` instead: no plane
 * depends on another to read it.
 *
 * ⚠️ The boundary is evaluated in **UTC**, unlike `documentYear` above. For 5.5 hours after
 * midnight on 1 April — 31 Mar 18:30 UTC to 1 Apr 00:00 UTC — a document issued in India on the
 * first day of the new financial year is stamped with the OLD one. Carried over verbatim from the
 * three implementations this replaces rather than quietly corrected: fixing it changes which
 * series a number is drawn from, so it is a decision about document numbering, not a tidy-up.
 * See note 52 §2.
 */
export const financialYear = (d: Date): string => {
  const y = d.getUTCFullYear();
  const start = d.getUTCMonth() >= 3 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
};

/**
 * The series value stored for a counter that does NOT restart each year.
 *
 * `org_code_sequences` keys on `(org_id, kind, series)` for every kind, because one counter shape
 * is easier to reason about than two. A bin, though, does not belong to a year: BIN-000412 is
 * numbered once and keeps its number for as long as the shelf exists. Those kinds store this
 * empty string, which reads in the table as "one series, for ever" and is a value rather than a
 * null so the primary key stays simple.
 */
export const NO_SERIES = '';
