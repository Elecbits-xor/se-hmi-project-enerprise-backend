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

### A live agreement locks the VENDOR, not the project

Once a vendor's PO is live their basket is committed, so **no line may move into or out of it** —
while every other vendor's lines stay editable.

| direction | why |
| --- | --- |
| a line **leaving** a locked vendor | changing or clearing it moves a total they signed a PI against |
| a line **joining** a locked vendor | adding to a live order means amending a signed document |

Both are reported in `skipped[]` as `LINE_LOCKED`, not thrown: 95 lines applying while 5 report is
a better answer than refusing all 100.

The earlier version keyed on the project — one live agreement froze every line — which is exactly
what mixed sourcing must not do, since a PO with vendor A would stop the customer sourcing the rest
of the BOM from vendor B.

### Adding lines to a vendor who already has an order

Refused, deliberately — neither amended nor split into a second order.

Amending changes an agreed total after signature, which is a renegotiation and should look like
one. A second live order for the same vendor means two POs and two payment flows for one
relationship, and the `(project_id, seller_org_id)` index forbids it anyway. Refusing says
something true: *finish or cancel this vendor's order before adding to it.*

The customer who wants those lines now can accept them from a **different** vendor immediately,
which is what per-vendor scoping buys.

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

---

## 13. Orders outrank what they reference: deletion becomes soft

`orders` now carries two `NOT NULL` foreign keys, both `ON DELETE RESTRICT`:

```
orders.project_id     -> projects(id)        RESTRICT
orders.seller_org_id  -> organizations(id)   RESTRICT
```

`project_id` was `SET NULL` before. That is incompatible with `NOT NULL`, and it was the wrong
posture anyway: an order is a financial record and outranks the project it bills for. Silently
orphaning it — leaving a paid order that can no longer say what it was for — is worse than
refusing the delete.

### The rule this sets, from here on

> **Anything an order references is soft-deleted, never hard-deleted.**

A project or an organization with orders against it cannot be removed from the database. If the
customer or the frontend wants it gone, that is a **status change** — archived, deactivated,
hidden — not a `DELETE`. The row stays so the order can still explain itself.

This is not a limitation to work around by clearing orders first. Deleting orders to permit a
project delete destroys the audit trail the constraint exists to protect. If a project must
disappear from every screen, it disappears from the *reads*.

### Why `RESTRICT` rather than a convention

The same reasoning as the composite tenant FK in §2: an invariant the database enforces cannot be
forgotten by the next person writing a cleanup script. A convention that orders must be preserved
survives exactly as long as everyone remembers it.

**What it costs:** any existing delete path for projects or orgs will now fail once orders exist
against them. That failure is the feature — but it means those paths need converting to soft
deletes before a project with orders is ever deleted in anger.

### Why the index had to change with it

```sql
-- was: UNIQUE (project_id)              WHERE status NOT IN ('cancelled','expired')
-- now: UNIQUE (project_id, seller_org_id) WHERE status NOT IN ('cancelled','expired')
```

Component sourcing buys one project from several vendors at once, so "one live order per project"
is the wrong invariant — it would permit only the first vendor. The correct one is **one live
order per (project, vendor)**.

Worth knowing: the old index had **never fired**. Every order predating this change had
`project_id = NULL`, and Postgres treats NULLs as distinct, so the constraint matched nothing.
Making `project_id` NOT NULL is what turns it into a real invariant rather than a no-op.

Fabrication and assembly are unaffected in behaviour: one accepted vendor means one seller, so the
pair permits exactly the single live order the project-only key was intended to.

---

## 14. The accepted quote is asked FOR a vendor, not asked and then filtered

The PO/PI flow used to resolve "the" accepted quote for a project and let callers check the vendor
afterwards:

```ts
const quote = await resolveQuote(orgId, projectId, kind);
return quote && quote.vendorOrgId === vendorOrgId ? quote : null;   // discover, then filter
```

That holds only while a project has exactly one acceptance. Component sourcing accepts per BOM
line, so several vendors can be accepted at once and **"the" accepted quote does not exist**. The
vendor has to be an input, not something read off the answer.

### The contract

```ts
interface AcceptedQuoteResolver {
  forVendor(customerOrgId, projectId, vendorOrgId): Promise<AcceptedQuoteView | null>;
}
```

One method, because **the caller always names the vendor** — so "does this vendor hold an accepted
quote" and "what is it" are the same question and the same query. A vendor with nothing accepted
resolves to `null`, which is exactly the case to refuse.

Both single-acceptance kinds share one implementation (`singleAcceptance`), so their behaviour is
identical to before: the offer counts only for the vendor that authored it, and the accepted set is
that vendor or nobody. **This was done while only fab and assembly implemented it**, deliberately —
the shape settles against two known-good cases before component sourcing is added to it (v2 step 3).

### `AcceptedQuoteView.offerId` is now nullable

Fabrication and assembly accept one offer, so the id is a real handle. A component-sourcing vendor's
quote is **N accepted lines summed** — there is no one offer to name, and any id we picked would be
one of twenty-two chosen arbitrarily.

Nothing is stored: `quote` is resolved live on every read from the quote tables and deliberately
never copied onto `po_pi_agreements`, so it always reflects what is *currently* accepted. That is
also why it was already nullable at the top level — a terminal agreement can outlive its acceptance.
So this change costs no migration; it is a response-contract change on the eight PO/PI endpoints
that return an agreement.

`costBreakdown` has the same problem and the same answer: it is shaped by fabrication's fixed cost
parameters, and a per-line basket does not reduce to them. It will be null for component sourcing.

### `issuePo` requires `vendorOrgId`

`POST /po/projects/:projectId` now takes `vendorOrgId` as a **required** field, for every project
kind. It is validated against the project's accepted quotes and never inferred.

**This fixes a live bug in fabrication and assembly, independent of component sourcing.** Inferring
the vendor meant `issuePo` raised a PO to whoever happened to be accepted at that instant — so a
customer whose acceptance changed since the page loaded got a formal PO to a vendor they did not
choose, with no error. Naming it turns that into a `409`.

An optional-with-fallback variant was rejected: it keeps that bug alive on the path that omits the
field, and leaves two code paths where the point of the change was to have one.

The alternative considered — auto-pick when exactly one vendor is accepted, `409` when several —
was dropped for the same reason. It also required a second resolver method (`acceptedVendors`) and
an error code (`PO_PI_VENDOR_REQUIRED`) that exist only to describe an ambiguity the caller could
simply have resolved.

---

## 15. What a component-sourcing quote is worth to PO/PI

A fabrication quote is one offer with a stored total. A component-sourcing quote is **N accepted
BOM lines summed**, so the resolver computes it:

```sql
sum(unit_price * coalesce(adjusted_qty, quantity))
  FROM the lines whose accepted_org_selection_id belongs to this vendor
```

That is the same basis the grid and the auto-forward use (§3), so a PO total can never disagree
with the cells the customer accepted.

### Mixed currency is refused, not converted

The query groups by currency, so an acceptance spanning two currencies comes back as more than one
row and the resolver returns `null` — surfacing as `PO_PI_NO_ACCEPTED_QUOTE`.

Reachable, if unusual: the platform vendor forwards USD from distributors while a partner vendor
may quote INR, and the schema permits either per entry.

**A PO is a signed commitment.** An absent total the customer has to resolve beats a confident one
computed on the hardcoded rate in `FX_RATES_TO_INR` — the same posture §12 takes for the
auto-forward.

Worth naming the tension: **CS checkout already converts** when it builds order items. So the two
disagree about whether mixed currency is acceptable. The honest resolution is that checkout's
conversion is the thing to revisit, not that PO/PI should copy it — a total is a commitment, an
order line is a charge, and the charge should not be quietly denominated on a stale constant
either.

### The fields that cannot be filled

| field | value | why |
| --- | --- | --- |
| `offerId` | `null` | no single offer — see §14 |
| `subtotalAmount` | same as `totalAmount` | component sourcing has no tax pass yet (checkout snapshots `taxRateBps: 0`), so a distinct subtotal would be invented |
| `costBreakdown` | `null` | fabrication's fixed parameters (pcbCost / freight / margin) have no meaning for a per-line basket |

### Consequence

`RESOLVER_FACTORIES` now has **no `null` entries**, so `PO_PI_UNSUPPORTED_KIND` no longer fires for
component sourcing. The `null` case stays in the type for the next project kind added — which
cannot compile until someone has considered it.

---

## 16. One currency per VENDOR per project

> A vendor's offers on one project must share a single currency. Two different vendors on the same
> project may use two different currencies.

Per vendor, not per project, because that is the granularity everything downstream already uses:
PO/PI is per `(project, vendor)` and orders are per `(project, seller_org_id)`. So each vendor's
basket has its own total, its own PO and its own order — and they never need to be added together.

```
elecbits  → USD (distributor-sourced)  → its own PO, its own order
Vendor B  → INR (local supplier)       → its own PO, its own order
```

### Why the rule exists

A vendor contradicting itself across currencies produces a basket with no honest total. PO/PI can
then only refuse it (§15), which is **late**: the customer has already accepted lines and is told
they cannot raise a PO, with nothing indicating which lines to change.

Holding it at write time means the mixed state is never created.

### Where it is enforced

`POST /quotes` and `PUT /quotes/:offerId`:

- all quotes in one request share a currency → else `400 QUOTE_CURRENCY_MIXED`
- that currency matches the vendor's other offers on the project → else `409 VENDOR_CURRENCY_MISMATCH`

Both **throw** rather than joining `skipped[]`: it is a property of the whole request, not of
individual lines, so reporting it per line would misdescribe it.

The check runs **after** the accept-lock filter, so it only considers lines that will actually be
written.

### Changing currency is possible, without a special case

The existing-currency lookup ignores the lines the request is replacing. So re-pricing every line
in one call leaves nothing to conflict with and the currency changes cleanly, while a partial
re-price in a new currency still conflicts. The exclusion does the work; no "is this a change?"
branch exists.

### The platform vendor is pinned to USD

Its prices come from distributors that quote USD, and **enrichment writes those offers without
passing through the guard**. Without a pin, an elecbits member could hand-enter INR before the
worker reaches the project, and the worker would then complete the mix itself — creating exactly
the state the rule forbids, through a path the rule does not cover.

One lookup per write (`isPlatformVendor`) closes it. Note this is a consequence of *where its
prices come from*, not a privilege: any vendor whose offers are API-sourced would be held the same
way by the ordinary rule.

### Why not USD-only for everyone

Considered and rejected. The **vendor is the seller of record** and issues the PI under its own
GSTIN. An Indian vendor invoicing an Indian customer in USD is an export transaction, with LUT and
FIRC obligations and different GST treatment — most partner vendors cannot do it, and those that
can would price in FX risk.

It also pushes the conversion onto the vendor at a rate nobody can see, which is the problem §12
exists to avoid.

### Not enforced in the database

A `CHECK` cannot express it: the rule spans rows (all of a vendor's offers must agree) and tables
(`bom_quote_offers` has no `project_id` — it reaches the project through `bom_quote_lines`).

The structural version would be a pin table:

```sql
vendor_project_currency (project_id, vendor_org_id, currency)
bom_quote_offers → FK (project_id, quoted_by_org_id, currency) → that table
```

A second currency then becomes impossible rather than merely refused — the same argument §2 and
§13 make about enforcing invariants in the schema. It costs a migration, denormalizing
`project_id` onto the offers, and a pin row on a vendor's first offer. Worth doing; not done.

---

## 17. Checkout is per vendor

`POST /payments/checkout` takes `vendorOrgId`. "Check out this project" is ambiguous once a project
carries a live order per vendor, so the caller names whose basket they are paying for.

Three things follow from it, and all three were previously project-wide:

| lookup | was | now |
| --- | --- | --- |
| PO/PI gate | `findActiveByProject` — *an* agreement | `findActiveByProjectVendor` — **this** vendor's |
| duplicate-order guard | `findActiveByProject` | `findActiveByProjectSeller` |
| CS order items | every offer the customer owns | only offers `quoted_by_org_id = vendorOrgId` |

### The guard finally mirrors its index

`uq_active_order_per_project_seller` permits one live order per (project, seller). The service
guard keyed on the project alone, making it **stricter than the constraint it backstops** — it
would have refused a second vendor's order that the database was happy to accept. Now the two agree
exactly: the service 409s on what the database refuses, and permits what it allows.

### Why the contributor must be vendor-scoped too

An order records **one** `seller_org_id`. Billing another vendor's offer under it produces lines
that contradict the order's own seller — an invoice from vendor A containing vendor B's parts.

The offer lookup filters on the vendor, so a foreign offer is simply not found and comes back as
`CHECKOUT_OFFER_NOT_FOUND`. Enforced by the query rather than a comparison the next writer could
omit.

### The pre-PO roll-up: `GET /projects/:id/vendor-totals`

Before raising any PO the customer needs to know what each vendor's accepted lines come to — a
project sourced from three vendors needs three POs, and this is what each will carry.

It sums the same way `findAcceptedTotalForVendor` does, so the roll-up and the PO total can never
disagree. Grouped by (vendor, currency) and folded to one entry per vendor, with `totals` as a
LIST: §16 holds a vendor to one currency, but this is a read and describes what is there rather
than assuming the rule held.

Component-sourcing only. For fabrication and assembly there is one accepted vendor and the customer
already knows which.

### The payments summary is grouped by vendor too

`GET /payments/project/:projectId` returned one order plus a `hasOrder` flag, which meant an
arbitrary vendor's order once a project could be bought from several. It now returns:

```jsonc
{ "projectId": "…",
  "orders": [ { "vendorOrg": {…}, "order": {…}, "installments": [], "payments": [] } ],
  "receipts": [ … ] }
```

`hasOrder` is gone — it is `orders.length > 0`. **Receipts stay project-wide**, deliberately: they
span the whole history, including orders from vendors with nothing live now, so grouping them under
a current vendor would hide them.

---

## 18. TODO — what is left, and what is knowingly inconsistent

Live gaps, in the order they should be closed. Each is deliberate; none is an oversight.

### 18.1 RESOLVED in v2 step 5 — the duplicate-order guard

`orderRepo.findActiveByProject` keyed on the project while its index keyed on (project, seller), so
the service was stricter than the constraint it backstopped. Checkout now takes a vendor and the
guard uses `findActiveByProjectSeller`, so the two match (§18).

### 18.2 Component-sourcing checkout — RESOLVED in v2 step 3

`RESOLVER_FACTORIES.component_sourcing` used to be `null`, so `resolveCustomerProject` threw
`PO_PI_UNSUPPORTED_KIND` and a CS project could never obtain an agreement — which meant the core
checkout gate (`pi_accepted`, unconditional) refused every CS checkout, and
`component-sourcing.checkout.ts` built order items nothing could pay for.

The resolver now exists (§15), so a CS project can raise a PO, receive a PI, and reach checkout.

**Still unproven:** no CS project has been taken through PO → PI → checkout against real data.
Worth testing after steps 4 and 5, which add per-vendor PO/PI reads and a vendor-scoped checkout.

(An earlier note claimed CS was "payable with no commercial agreement". That was wrong: the gate
was moved into the payment core and is unconditional.)

### 18.3 Migration 0062 cannot replay against a non-empty `orders` table

It does `ALTER COLUMN project_id SET NOT NULL` and `ADD COLUMN seller_org_id uuid NOT NULL`, both
of which fail if any row exists. It applied locally only because `orders` was emptied first.

Before this reaches an environment with real orders, either clear them there too, or split it into
add-nullable → backfill → tighten. **Do not discover this during a deploy.**

### 18.4 `RESTRICT` will break existing delete paths

Any code that deletes a project or an organization now fails once orders reference it (§13). That
failure is intended, but those paths must be converted to soft deletes before anyone tries it.
Not yet audited — a grep for project/org delete endpoints is the next step.

### 18.5 PARKED — a paid order blocks that vendor forever

`uq_active_order_per_project_seller` treats only `cancelled` and `expired` as terminal, so a
**fully paid** order still counts as live and refuses a second order for the same vendor on that
project.

Accepted as-is for now. It only surfaces when a customer wants to order from the same vendor twice
on one project, which is not a flow that exists yet. Whether `paid` / `completed` join the terminal
set is an order-lifecycle question, not a component-sourcing one — revisit it when re-ordering is
actually built.

### 18.6 Smaller, already recorded

- The platform vendor stays `pending` when a project's last line ends `failed` with no offers (§5).
- `hasAcceptedQuote` / `RFQ_CLOSED` returns false for CS, so sharing stays open until checkout.
  Decided, never exercised.
- `requireRole('owner')` on the vendor forward endpoint is untested — no non-owner vendor account
  existed during testing.
- Cross-vendor grid isolation is proven by construction (`quoted_by_org_id` on every offer read),
  never with two live vendor tenants on one project.
