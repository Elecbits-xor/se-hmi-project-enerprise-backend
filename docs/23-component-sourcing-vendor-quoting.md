# 23 — Component sourcing: vendor quoting

The decisions the component-sourcing quoting code depends on. Every `docs/23 §N` comment in
`src/features/component-sourcing/` points here.

This is the reasoning, not a tutorial: each section answers "why is the code shaped like this",
because that is the part the next person cannot recover from reading it.

---

## 1. Scope — one accepted vendor per project

Vendors quote a customer's BOM, an owner forwards what the customer may see, and the customer
accepts. The same shape as fab and assembly, one level down: fab settles per **project**,
component sourcing settles per **BOM line**.

**v1 assumes the customer accepts one vendor for the whole BOM.** That is what keeps PO/PI,
orders, payments and checkout untouched — one accepted vendor means one agreement, one order, one
checkout, exactly as fab has today.

**The storage is still per line**, because that is what makes the next step free. The day mixed
sourcing is wanted — 50 lines from one supplier, 50 from another — it is a service and UI change
only: the tables, foreign keys and uniqueness already allow it. No second migration on live quote
data.

The one thing to hold to: **do not let the v1 assumption leak into the schema.** Anything that
records "the project's accepted vendor" as a single value recreates fab's shape at the wrong
granularity and has to be undone.

---

## 2. Three tiers

```
bom_quote_offers          every frozen candidate price      (tier 1)
bom_quote_org_selections  what each org FORWARDS per line   (tier 2)
bom_quote_lines           the forward the customer ACCEPTED (tier 3)
```

An offer is a price that exists. A **selection** is a price an org stands behind. An
**acceptance** is a price the customer is buying. Collapsing any two of those loses a distinction
the business depends on.

Two columns carry the attribution:

- `quoted_by_org_id` — **whose** offer this is. Distinct from `source`: a DigiKey price is
  *sourced* from DigiKey but *quoted by* the platform vendor, which offers it like any other
  vendor. This is what gives the comparison grid one column per vendor.
- `quoted_by_membership_id` — **who typed it**, `NULL` for an API-sourced offer because nobody
  did. That NULL is load-bearing: it is how API offers are told apart from hand-entered ones, and
  it is the predicate on both partial unique indexes.

`bom_quote_org_selections` carries `(project_id, org_id)` as a composite FK to
`projects(id, org_id)`, so the tenant is **unfalsifiable** rather than conventional — `org_id`
cannot name an org that does not own the project.

---

## 3. The auto-forward rule

The platform vendor (elecbits) is a normal vendor with a head start: enrichment freezes a DigiKey
and a Mouser offer per line, both attributed to it. A selection is unique per `(line, org)`, so
exactly one can be forwarded. This rule picks it:

> **same currency → lowest line total → shortest lead time → more stock → lower MOQ → source name**

Priced offers only — anything carrying a `reason` (`out_of_stock`, `not_found`, `no_price`) is not
a candidate.

**Line total, not unit price.** `unit_price × coalesce(adjusted_qty, quantity)`. MOQ makes the two
disagree: a cheaper unit price behind a 5,000-piece minimum loses to a dearer one that fits the
quantity actually being bought.

**Lead time nulls rank last** — an unknown lead time is not a fast one. **Known stock beats
unknown**, matching `stockRank` in `component-sourcing.variation.ts`, so a variation and a supplier
are never chosen by two different standards.

**The final key is the source name, alphabetically.** Everything above can tie. Without a
deterministic last key the winner depends on row order, so a re-freeze could silently reshuffle
which supplier is forwarded while no price changed. Arbitrary, but *stable*.

### What this changes for the customer

They no longer pick DigiKey vs Mouser — they pick **elecbits**, and the distributor choice becomes
elecbits' own sourcing decision. That is a capability the customer loses, recorded here so it is a
decision rather than a side effect.

The alternative — showing DigiKey and Mouser as separate columns — makes elecbits two vendors in
the grid, leaving it no single quote to accept wholesale, which contradicts §1.

---

## 4. A line with no project: skip the forward, do not block

`bom_line_items.project_id` is nullable (`ON DELETE SET NULL`); a selection's `project_id` is
`NOT NULL` because it needs the pair for the composite FK. So a line with no project cannot carry
a forward.

**Freeze the offers, skip the selection.** The line keeps its prices and simply has no forwarded
quote — correct, since there is no project for anyone to quote against.

Making it mandatory was considered and loses on one case: a deleted project orphans its lines, and
a re-quote of those lines would then fail permanently, turning the enrichment worker into a job
that can never drain. Skipping degrades; refusing breaks.

---

## 5. When the platform vendor counts as having submitted

`rfq_recipients.status` is what the customer's recipient list reads. Fab flips it the moment it
prices, because a fab quote is one call for the whole project. Component sourcing prices line by
line, so the flip has to be **chosen**.

> **Mark submitted when no line on the project is still awaiting enrichment.**

Not the first line: under §1 the customer accepts wholesale, so claiming "submitted" after line 1
of 500 advertises a quote that does not exist.

Not "every line priced" either: plenty never are (`not_found`, `out_of_stock`), so that condition
would never be met on a real BOM. Every line does reach a *terminal* enrichment state, so
"nothing still pending" is both honest and reachable.

The current line is excluded from the count because the worker settles its status just *after* the
freeze transaction — at that moment it is still in flight.

**Promotion only.** The write is guarded to `status = 'pending'`. The grid fills progressively, so
a customer can accept while later lines are still enriching, and an unguarded write would demote
that `accepted` back to `submitted` — leaving the RFQ inbox contradicting an acceptance the quote
line still records.

### Known gap

A line that ends `failed` **without offers** never calls the freeze, so the check never runs. If
the last line of a project takes that path the vendor stays `pending`. Closing it means moving the
check to where line status settles, which costs the atomicity this section relies on — a real
trade, deferred deliberately.

---

## 6. Enrichment must not destroy or move what a vendor committed to

The freeze once deleted the whole `bom_quote_lines` row and let offers cascade. Two guards
replaced that:

**Delete only API offers.** The quote line is get-or-created, and the delete is scoped to
`quoted_by_membership_id IS NULL`. A vendor can price a line before the worker ever reaches it —
`quote_line_id` is `NOT NULL`, so their offer hangs off that row — and the old delete cascaded
their price away on a refresh they never saw. This is ordinary timing on a BOM enriched in
batches, not a rare race.

**A re-freeze is a whole no-op on an accepted line.** Before writing anything, the freeze checks
whether the line's acceptance is *this org's own* selection, and returns if so.

Refreshing would damage the acceptance twice: deleting the accepted offer nulls the selection's
pointer (`ON DELETE SET NULL`), and the re-forward then aims it at whatever the distributor
charges today. Either way the acceptance survives while the number under it silently changes.

Scoped to our own selection deliberately — a line the customer accepted from **another** vendor
should still refresh, because our price there is a losing quote, not a commitment.

---

## 7. Only forwarded offers reach the customer

An offer a member entered but nobody forwarded is that org's working note. If the customer can see
it, forwarding means nothing.

The customer grid enforces this **structurally**, with an inner join requiring the offer to be the
one its own org forwarded:

```sql
INNER JOIN bom_quote_org_selections s
  ON  s.bom_line_item_id  = l.bom_line_item_id
  AND s.quoted_by_org_id  = o.quoted_by_org_id   -- the offer's OWN org
  AND s.selected_offer_id = o.id
```

A draft has no row satisfying that, so it cannot appear regardless of anything else. The org
predicate matters: without it, one vendor forwarding a line would let another's draft through on
the same line.

The platform vendor is included on the same terms — its offers are auto-forwarded (§3), so they
pass the same filter rather than being special-cased.

Accepting is likewise a **lookup, never a write**. An earlier version created the selection and
repointed it at whatever the customer picked, which let the customer silently rewrite what a
vendor had committed to, and accept an offer nobody forwarded.

---

## 8. Forwarding is per line, and bulk

A vendor prices whatever lines it can and forwards each independently; the customer takes line 7
from one supplier and line 8 from another. So `bom_quote_org_selections` is keyed per
`(line, org)`, and "forward" is a **bulk** action over a list.

**One transaction, always.** A vendor with 60 priced lines forwards 60 selections at once, because
a half-forwarded basket reads to the customer as a complete quote — worse than no quote at all.
The same reasoning makes the customer's accept bulk and project-scoped: applied in pieces it can
leave a project sourced from two vendors, a state v1 has no PO, order or checkout for.

**Skips are reported, not thrown.** A line that cannot be written comes back in `skipped[]` with a
reason while the rest of the batch applies. Rejecting the whole call on one bad line means a
vendor can never revise a partly-accepted BOM — precisely the state a long-running project lives
in.

`offerId: null` withdraws **one line**, not the quote. That differs from fab, where `null` means
"withdraw the quote", and it is why the RFQ status is recomputed rather than asserted (§11).

---

## 9. A vendor never sees another vendor's prices

Every vendor-side offer read carries `quoted_by_org_id = :callerOrgId`. The route proves the
caller is an invited vendor of the project; these predicates make that all they can reach.

The vendor's own grid deliberately shows **all** of its offers, forwarded or not — that is the
screen an owner uses to choose. `isForwarded` is derived by comparing against the line's forwarded
pick rather than stored, so it cannot go stale.

---

## 10. The accept-lock

Once a quote is accepted it is a commitment, and three writes have to respect that:

| write | behaviour |
| --- | --- |
| vendor edits an offer | `409 OFFER_ACCEPTED` |
| vendor withdraws a forward | reported as `ACCEPTED_LOCKED`, batch continues |
| enrichment refreshes the line | freeze is a no-op (§6) |

A line is locked for an org only when the accepted selection is **that org's own**. The tempting
check — "is the line accepted at all?" — would freeze every vendor the moment any one of them won.
A customer accepting a rival's quote leaves your price fully editable; it simply did not win.

Changing an acceptance is additionally refused while a **live PO** exists, since that would
invalidate a document the vendor has already acted on. That lock is **project-wide in v1**: one
accepted vendor means one agreement covering every line, so per-line and project-wide are
equivalent. Per-line becomes necessary with mixed sourcing — a PO with vendor A must not freeze
sourcing from vendor B — and is deferred, not overlooked.

---

## 11. The RFQ status is a set difference, not a swap

Fab's `syncAcceptedRecipient` is one-in-one-out: accepting B demotes A. That is right when a
project has a single accepted quote.

Per-line acceptance means **several vendors can be `accepted` at once**, and one falls back to
`submitted` only when its **last** accepted line goes. So the status is recomputed from the tables
after every write:

- orgs with ≥1 accepted line → `accepted`
- orgs still forwarding, none accepted → `submitted`

Likewise on the vendor side: `submitted` while any forwarded line remains, `pending` once the last
is withdrawn.

**Never inferred from the request.** A vendor withdrawing 10 of 60 lines sends an all-null body
while remaining very much submitted — the request describes a delta, the status describes the
whole project. The recount runs inside the same transaction, or two concurrent withdrawals can
each see one line remaining and neither flip.

These queries live in the component-sourcing repository rather than the RFQ one because they read
component-sourcing tables; RFQ owns only the status primitive they call.

---

## 12. Currency: refuse, never convert

Both distributors quote USD, and no line has been observed with offers in more than one currency.
The auto-forward compares same-currency offers and **forwards nothing for a line whose priced
offers disagree on currency**.

Converting would mean ranking on the hardcoded INR rate in `FX_RATES_TO_INR`, which silently picks
the wrong supplier. An empty cell the customer can see and act on beats a confident wrong answer.

Offers forward in their source currency; the customer compares currencies with their own
judgement. That is the same posture fab takes with JLCPCB prices in USD.
