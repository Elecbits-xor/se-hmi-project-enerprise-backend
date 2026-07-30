# Component sourcing — logic & edge cases (detailed review reference)

A complete, example-driven map of every rule the code enforces, end to end. Ordered
along the request path. Every case listed is actually implemented (file references
inline). Worked numeric examples are given for anything non-obvious.

---

## 0. Pipeline at a glance

```
BOM upload → AI parse (extracted_bom)
   → user edits & saves → updated_bom (duplicate MPNs merged)
      → project create → bom_line_items enqueued (one per quotable row)
         → enrichment worker claims a batch (FOR UPDATE SKIP LOCKED)
            → enrichLine(line):
                 for each configured provider:
                    fresh cache hit? reuse : call the API
                 resolve/create the catalog component
                 cache found parts (whole variation set)
                 per provider: selectVariation(variations, line.qty) → per-line reason + offer
                 classify the line: sourced | no_source | transient | failed
            → freeze the per-provider snapshot (bom_quote_offers) — BEFORE settling
            → settle the line status + apply retry policy
         → quotations read: progress + per-line, per-provider offers
         → (optional) user manually selects one offer per line
```

Two storage planes, deliberately separate:
- **`supplier_offers`** — a *mutable, 5-day cache* per `(component, source)`, holding
  the full variation set. Quantity-agnostic.
- **`bom_quote_offers`** — an *immutable snapshot* per `(quote line, provider)`, the
  exact price/stock/reason chosen at quote time. This is what the quotations screen
  reads, so an old project keeps its pricing forever even after the cache refreshes.

---

## 1. Line lifecycle & the work queue (`bom_line_items`)

`enrichment_status` **is** the queue — there's no separate job table.

| status | meaning | next |
|---|---|---|
| `pending` | queued, not yet claimed (fresh insert, or requeued after a transient error) | claimed → `fetching` |
| `fetching` | a worker owns it right now | settles, or reclaimed if stale |
| `sourced` | ≥1 provider confirmed + priced it this run; `component_id` set | terminal |
| `no_source` | every provider gave a terminal "no offer" (fake/typo/unpriceable) | terminal — **do not retry** |
| `failed` | a transient error hit the attempt cap, **or** a terminal precondition failed on the first pass (`not_configured` — no providers); `error` holds the reason string | terminal (manual re-run) |

**Claiming** (`claimBatch`): `SELECT … WHERE enrichment_status = 'pending' … FOR
UPDATE SKIP LOCKED LIMIT 20`, flips them to `fetching`, and **bumps `attempts`**.

Edge cases & how they're handled:
- **Two workers race for the same row** → `SKIP LOCKED` guarantees each pending row is
  claimed by exactly one worker; the other skips it.
- **A worker crashes while a row is `fetching`** → the row would be stuck forever.
  Guard: `sweepStale(5 min)` resets any row `fetching` longer than
  `STALE_FETCHING_MINUTES` back to `pending`. The sweep is **time-gated** (runs at most
  every `SWEEP_INTERVAL_MS` = 2 min) and runs at the **start of every tick**, so it
  fires even on a queue that's never empty. It runs *before* the claim, so a reclaimed
  row is re-picked in the same tick.
- **A row that keeps failing forever (poison row)** → `attempts` is bumped on each
  claim; once `attempts >= MAX_ATTEMPTS` (2) a transient outcome settles `failed`
  instead of requeueing.
- **A BOM row that can't be quoted** (blank MPN, qty ≤ 0, non-finite qty) → skipped at
  enqueue, never becomes a line.
- **Rendering order** → batch inserts share `created_at`, so ordering uses a dedicated
  0-based `position` column; the quotations query is `ORDER BY position, id`.

---

## 2. Duplicate-MPN merge (on BOM save, `PATCH /bom/:id`)

`bom.service.ts` `mergeDuplicateMpns`, run before `updated_bom` is persisted so
everything downstream is deduped from one source of truth.

- **Group key**: `normalizeMpn(mpn)` = trim + lowercase.
- **Quantity**: summed across duplicates.
- **manufacturer / description / comment**: first occurrence wins.
- **designator**: concatenated (`"R1"` + `"R2"` → `"R1, R2"`), blanks skipped.
- **Audit**: `merged_source_rows` stores the original rows, but **only for MPNs that
  actually had duplicates**, so the UI can show what merged.

Example — input rows:
```
{ mpn: "RC0402", qty: 100, designator: "R1" }
{ mpn: "rc0402", qty: 50,  designator: "R2" }   ← same MPN, different case
{ mpn: "GRM155", qty: 10,  designator: "C1" }
```
Result `updated_bom`:
```
{ mpn: "RC0402", qty: 150, designator: "R1, R2" }
{ mpn: "GRM155", qty: 10,  designator: "C1" }
```
`merged_source_rows`: the two `RC0402` originals (the `GRM155` singleton is not recorded).

---

## 3. Provider fetch (`digikey.ts`, `mouser.ts`)

A provider returns a `ProviderResult` and classifies **only what it alone can see** —
does the part exist, and did the call succeed. It does **not** decide stock/price
outcomes, because those are quantity-relative (decided per line downstream).

```
reason: null            → FOUND: component + variations[] (+ currency, leadTimeDays, raw)
reason: 'not_found'     → provider doesn't carry this MPN
reason: <transient>     → the call failed
```

### 3.1 `reason` codes (`OFFER_REASONS`) and retry class

| reason | who sets it | class |
|---|---|---|
| `null` (priced) | selector picked a real, priced variation | offer |
| `out_of_stock` | selector: chosen variation stock is an explicit `0`; **or** no priceable variation **and** product-level stock is an explicit `0` | terminal, counts as an "offer" |
| `not_found` | provider: MPN not carried | terminal, no offer |
| `no_price` | found but no variation has an orderable price **and** product-level stock is > 0 or unknown | terminal, no offer |
| `auth_error` | provider: credentials rejected (401/403) | transient |
| `token_error` | DigiKey: token fetch/refresh failed | transient |
| `rate_limited` | provider: HTTP 429 | transient |
| `server_error` | provider: 5xx, or Mouser 200 + `Errors[]` | transient |
| `timeout` | provider: no response before the 30s abort | transient |

**Terminal vs transient matters**: terminal reasons never retry; transient ones let the
line requeue (up to the cap).

### 3.2 DigiKey specifics
- **OAuth token**: client-credentials, cached in-process, refreshed 60s before expiry.
  **Single-flight** (`inFlightToken`) so concurrent lines share one refresh instead of
  each firing a token request. 401/403 → `auth_error`; any other token failure →
  `token_error`.
- **Rate limit**: token-bucket `acquire()` (waits, never fails) at **120/min**;
  acquired before *both* the token call and each product call (they share the quota).
- **Timeout**: `AbortSignal.timeout(30_000)` on token + product fetches; abort → `timeout`.
- **404** → `not_found`; other non-OK → `classifyHttpError` (429 → rate_limited, 5xx →
  server_error, else server_error/auth as mapped).
- **No `ManufacturerProductNumber` in the body** → `not_found` (defensive).
- **Variations**: `mapVariations` maps **every** `ProductVariations[]` entry
  (packaging, MOQ, stock, price breaks). No `[0]` shortcut.

### 3.3 Mouser specifics
- **Rate limit**: token bucket at **28/min** (a touch under Mouser's ~30/min ceiling, for
  throttle headroom — gateway throttling surfaces as 401/403 → `auth_error`).
- **Soft errors**: Mouser returns invalid-key / throttle as **HTTP 200 + `Errors[]`** →
  mapped to `server_error` (transient), *not* a false `not_found`.
- **Not found**: 200 with empty `Parts[]` → `not_found`. Otherwise prefer an exact
  (case-insensitive) MPN match, else the first part.
- **Prices** are strings with a currency symbol (`"₹655.06"`) → parsed to numeric;
  Mouser gives no line total, so `totalPrice = qty × unitPrice` is derived (to match
  DigiKey which returns it).
- **Single variation**: Mouser has one packaging per part → a one-element
  `variations` array (full multi-variation support deferred).

### 3.4 Field-normalization edge cases (both providers)
- **Missing MOQ** → `?? 1` (treated as "no minimum").
- **Missing (per-variation) stock** → left **`undefined`** (unknown). **Not** coerced to
  0 — unknown stock must not masquerade as out-of-stock.
- **Product-level stock** (`ProviderResult.stock`: DigiKey `QuantityAvailable`, Mouser
  `AvailabilityInStock`) is captured **separately** from per-variation stock and cached
  on `supplier_offers.stock`. It's used **only** to disambiguate a part that has **no
  priceable variation**: explicit `0` → `out_of_stock`, else (>0 or unknown) → `no_price`
  (see §6.1 / §3.1). Left `undefined` when the provider doesn't report it.
- **Lead time** is product-level (DigiKey `ManufacturerLeadWeeks` → days; Mouser
  `LeadTime` text → days) — it lives on the offer, **not** per variation.
- **Currency** is offer-level (one per part), **not** per variation.

---

## 4. Cache (`supplier_offers`, one row per `(component, source)`)

- **Stored**: the full `variations` jsonb set + offer-level `currency`,
  `lead_time_days`, product-level `stock`, `raw`. No pre-selected scalar price columns
  (they were dropped in migration 0016).
- **Caching predicate**: cache whenever the part is **found** (`reason === null` and
  `variations` present) — *independent* of this line's per-qty outcome. This is
  essential: a part out-of-stock at qty 5 but stocked at qty 2000 must still be cached.
  Errors / not-found are **never** cached (they exist only on the frozen snapshot).
- **TTL**: `expires_at = now + 5 days`. `findFreshOffers` returns rows with
  `expires_at > now()`; a hit means **reuse with zero API calls**. `upsertOffer`
  overwrites the variation set and resets `fetched_at` / `expires_at`.
- **Reuse is per-line-correct**: `fromCache` returns `reason: null` + the stored
  variations **and product-level `stock`**; the per-line `out_of_stock` / `no_price` is
  **re-derived** by the selector at the line's own quantity. So one cached row serves any
  quantity correctly — including the no-priceable-variation stock split, since `stock` is
  cached too.

Edge cases:
- **Cache row with `null`/empty variations** (legacy, or a found-but-no-packaging part)
  → `fromCache` yields `undefined` variations → selector returns kind `no_price`, then the
  product-level `stock` decides `out_of_stock` (explicit 0) vs `no_price`. No crash.
- **Partial cache** — one provider fresh-cached, another not → the fresh one is reused,
  the other is called. Every configured provider is represented every run (never "only
  the cached provider").

---

## 5. Component resolution (`components`, the global catalog)

- The component row is **upserted only** when:
  1. **creating** a brand-new catalog row (first time we see the MPN), or
  2. the **owning** provider — the one already recorded as `primary_source` — is the
     provider that was **freshly fetched** this run.
- It is **never** overwritten from a lower-preference provider we happened to fetch
  (e.g. don't let a fresh Mouser fetch clobber a richer DigiKey-owned row).
- **Full cache hit** → component left exactly as-is.
- A fake / not-found / unpriceable MPN keeps `component_id = NULL` and is **never**
  promoted into `components`.

Worked example: MPN owned by `digikey` (its `primary_source`). This run, DigiKey is a
cache hit and Mouser is freshly fetched. `owner = the fresh outcome with a component`
= Mouser, but `owner.source ('mouser') !== existing.primarySource ('digikey')`, so the
component is **not** rewritten — DigiKey's richer data is preserved.

---

## 6. Variation selection (`selectVariation` — the core algorithm)

Pure function. Input: the provider's `variations[]` + the **line quantity** `qty`.
Output: `{ kind: 'selected', offer } | { kind: 'no_price' }`.

### 6.1 Setup / candidate filtering
- `priceableBreaks(v)`: keep tiers with `unitPrice > 0`, sorted ascending by break qty.
- A variation is a **candidate** only if it has ≥1 priceable tier.
- Resolve per candidate: `moq = variation.moq ?? 1`; `stock = variation.stock`
  (kept `undefined` when unknown — **never** `?? 0`).
- **No candidates** → the selector returns kind **`no_price`**. `resolveOutcome` then
  refines it with the **product-level stock**: an explicit `0` → reason `out_of_stock`,
  otherwise (stock > 0 or unknown) → reason `no_price`. So "real part, has stock, but no
  orderable price" reads as `no_price`, while "real part, zero stock, no price" reads as
  `out_of_stock`.

### 6.2 Price at a quantity (`priceAtQty(breaks, target)`)
Walk the ascending breaks; take the `unitPrice` of the **highest** break whose
`qty ≤ target`. If none qualifies (all break qtys exceed target), use the smallest
tier's price.

Example — breaks `[{1,$0.50},{10,$0.30},{100,$0.20}]`:
- target 5 → `$0.50` (only the qty-1 tier applies)
- target 50 → `$0.30`
- target 5000 → `$0.20` (highest tier)

### 6.3 Case A — at least one variation is orderable now (`MOQ ≤ qty`)
`adjustedQty = qty`. Choose by **availability tier**, cheapest *within* the best tier:

1. **Fulfillable** = `stock ≥ qty`, **or** unknown stock → cheapest of these. Else…
2. **Partial** = `0 < stock < qty` → cheapest of these; add flag `insufficient_stock`.
   Else…
3. **Zero** = all eligible have `stock = 0` → cheapest; `outOfStock = true`.

Worked example — line **qty 500**, eligible variations:

| variation | stock | unit @ 500 |
|---|---|---|
| A Tape&Reel | 0 | $0.10 |
| B Cut Tape | 200 | $0.11 |
| C Tray | 1000 | $0.12 |

- Fulfillable = {C} (1000 ≥ 500) → **C chosen** at $0.12, no flags. (A is cheaper but
  dead; B has some stock but can't cover 500 — C is picked because it *can*.)
- If C didn't exist → Partial = {B} → **B** at $0.11 + `insufficient_stock`.
- If only A existed → **A** at $0.10, `out_of_stock`.

### 6.4 Case B — every MOQ exceeds the line qty (forced over-buy)
Prefer variations **with stock** (`> 0` or unknown), then **lowest MOQ** (least
over-buy), then cheaper at that MOQ, then more stock. `adjustedQty = chosen MOQ`; add
flag `qty_bumped_to_moq`. If nothing has stock → lowest-MOQ zero pick → `out_of_stock`.

> **Why lowest MOQ, not lowest price?** In Case B each variation is priced at *its own*
> MOQ, and higher MOQ usually means a lower unit price. Picking by unit price would
> systematically choose the **highest**-MOQ variation → maximum over-buy. Example: need
> 5, A = MOQ 2000 @ $0.10, B = MOQ 10000 @ $0.08. Lowest price → B → you'd commit to
> 10,000 pcs. Lowest MOQ → A → 2000. So least-over-buy wins.

Worked example — line **qty 5**, all MOQs > 5:

| variation | MOQ | stock | unit @ MOQ |
|---|---|---|---|
| A | 2000 | 0 | $0.10 |
| B | 3000 | 8000 | $0.09 |
| C | 5000 | 6000 | $0.08 |

- With-stock = {B, C}. Lowest MOQ among them = **B (3000)** → chosen at $0.09,
  `adjustedQty = 3000`, flag `qty_bumped_to_moq`. (A is lower MOQ *and* cheaper but 0 stock,
  so it's skipped.)
- If B and C were both 0 stock → fall back to all candidates → lowest MOQ = **A
  (2000)** → `qty_bumped_to_moq` + `out_of_stock`.

### 6.5 Tiebreaks
- `stockRank = stock ?? -1` → a **known** stock always outranks unknown (`-1`) for the
  "more stock" tiebreak (prefer what we can confirm).
- `cheapestAt`: unit price → higher `stockRank` → lower MOQ → first seen.
- `lowestMoq`: MOQ → cheaper at that MOQ → higher `stockRank`.

### 6.6 Post-selection reason & flags
- `outOfStock` **iff** chosen `stock === 0` (explicit) → caller sets reason
  `out_of_stock`.
- **No-priceable-variation case** (selector returns kind `no_price`): `resolveOutcome`
  maps it to reason `out_of_stock` when the **product-level** stock is an explicit `0`,
  else `no_price`.
- `insufficient_stock` flag **iff** `stock != null && stock < adjustedQty` and not zero.
- `qty_bumped_to_moq` flag **iff** Case B.
- The two flags can co-exist (Case B where the chosen MOQ also exceeds its stock).

### 6.7 Full selection edge-case catalog

| # | Situation | Result |
|---|---|---|
| 1 | No variations, or none priceable, product stock > 0 or unknown | `no_price` |
| 1a | No variations, or none priceable, **product stock = 0** | `out_of_stock` |
| 2 | A variation has no positive-price breaks | dropped from candidates |
| 3 | Breaks unsorted / multi-tier | sorted; price = highest tier ≤ qty |
| 4 | All break qtys above the line qty | smallest tier price used |
| 5 | `MOQ ≤ qty` and something has `stock ≥ qty` | cheapest fulfillable |
| 6 | `MOQ ≤ qty`, only partial stock exists | cheapest partial + `insufficient_stock` |
| 7 | `MOQ ≤ qty`, all eligible `stock = 0` | cheapest + `out_of_stock` |
| 8 | cheapest eligible is 0-stock, another eligible has stock | the in-stock one wins |
| 9 | All `MOQ > qty` | lowest-MOQ **with stock** + `qty_bumped_to_moq`, `adjustedQty = MOQ` |
| 10 | All `MOQ > qty` and chosen MOQ > its stock | `qty_bumped_to_moq` + `insufficient_stock` |
| 11 | All `MOQ > qty` and everything 0-stock | lowest-MOQ zero pick + `qty_bumped_to_moq` + `out_of_stock` |
| 12 | Missing MOQ | treated as `1` |
| 13 | Missing (unknown) stock | treated as available; no OOS/insufficient; chosen on price/MOQ; ranks below known stock on ties |
| 14 | Explicit `stock = 0` | `out_of_stock` |
| 15 | Price tie | more (known) stock, then lower MOQ |

---

## 7. `reason` vs `flags` — two independent axes

- **`reason`** answers *"is this a real price?"* — `null` = priced; anything else = not
  a usable price (and drives retry: terminal vs transient).
- **`flags`** (`qty_bumped_to_moq`, `insufficient_stock`) ride **alongside a priced
  (`reason = null`) offer** — it *is* a real, buyable price; the buyer just needs a
  heads-up. Stored as an array (both can apply); empty = clean.
- **Boundary rule**: `stock = 0` → `reason = out_of_stock` (no `insufficient_stock`
  flag — the reason supersedes). `0 < stock < needed` → `reason = null` +
  `insufficient_stock`. A flagged offer is still **selectable** (see §12).

---

## 8. Freeze — the immutable snapshot (`bom_quote_offers`)

- **One row per provider attempted**, including out-of-stock / not-found / errored ones
  (price null, `reason` set), so the admin grid can render every provider's cell and
  reproduce it for an old project.
- Frozen fields per line × provider: `quantity` (the line's requested qty),
  `adjusted_qty` (the qty actually priced at), `unit_price`, `price_breaks`, `stock`,
  `moq`, `lead_time_days`, `currency`, `reason`, `flags`, `component_id`,
  `source_ref_id` (provenance back to the `supplier_offers` row it came from).
- **`adjusted_qty` / `flags` are per provider** — never hoisted to the line — because
  each provider's chosen variation can bump to a different MOQ / hit a different stock
  limit.
- **Idempotent** (`freezeQuote`): deletes any existing snapshot for the line (offers
  cascade), then re-inserts. A retry never stacks duplicates, and the
  `UNIQUE(bom_line_item_id)` on `bom_quote_lines` closes the concurrent double-freeze
  race (the second insert fails rather than duplicating).
- **Freeze BEFORE settle**: the snapshot is written before the line status flips, so a
  crash between the two self-heals — the sweep re-runs the line and the idempotent
  freeze replaces the snapshot.

---

## 9. Line classification (`enrichLine`, after resolving all providers)

- **`sourced`** ⇔ at least one outcome is a real offer (`reason === null` **or**
  `out_of_stock`) **and** a component exists.
- **`no_source`** ⇔ every outcome is `not_found` **or** `no_price` (all terminal "no
  offer"). Don't retry.
- **`transient`** ⇔ otherwise — someone hit a transient error and nobody produced an
  offer. Retry.
- **`failed` (terminal)** ⇔ a condition the line can never recover from, recorded
  verbatim with no retry. Today the only case is zero configured providers (below).

Edge cases:
- **Zero configured providers** → `failed` with `error = 'not_configured'`, **settled on
  the first attempt — no retries**. Rationale: provider config is static for the
  process' lifetime, so retrying is futile and would only burn the 3 attempts down to a
  meaningless `"unknown error"`. It is *not* `no_source` (that means "we reached the
  distributors and nothing was quotable"); this is a deployment misconfiguration, so the
  reason must say so. (This also sidesteps the `every([]) === true` trap — an empty
  outcome list must never classify as a vacuous `no_source`.) Fixing the credentials +
  redeploy does **not** auto-drain already-`failed` lines; they need a manual re-run.
- **`out_of_stock` counts as sourced** — the part is real and quotable; the cell just
  shows out-of-stock. (`hasOffer = reason null || out_of_stock`.)
- **`no_price` counts toward `no_source`** — a real-but-unpriceable part can't be quoted.

---

## 10. Worker retry & settle (`enrichment.worker.ts`)

- `sourced` → freeze snapshot → `markSourced(component_id)`.
- `no_source` → freeze snapshot → `markNoSource` (clears any prior error).
- `failed` → `markFailed(reason)` **immediately** (no freeze, no retry). Used for
  `not_configured`; the reason string is stored verbatim in `error`.
- `transient` → `settleTransient`:
  - `attempts >= 3` → freeze whatever offers exist (if any) + `markFailed(reason)`,
    where `reason = summarizeReasons(offers)` (distinct offer reasons joined, e.g.
    `"timeout, server_error"`).
  - else → `requeue` (status → `pending`); **no freeze** (nothing terminal yet).
- **Unexpected throw** inside a line (DB error / bug) → caught, logged, treated as
  transient with **no** offers to freeze; retries under the cap, then fails with the
  error message.
- A batch of 20 runs concurrently via `Promise.allSettled` — one bad line never aborts
  the batch.
- **Retry timing**: a requeued (`pending`) line is eligible immediately; it's re-claimed
  on a later tick (poll every ~3s), **no backoff**, until `attempts` hits 3.

---

## 11. Quotations read (`GET …/orgs/:orgId/component-sourcing/bom-files/:bomFileId/quotations`)

- Returns:
  - `progress` — counts by status (`pending/fetching/sourced/no_source/failed/total`),
    **derived in-memory** from the returned lines (no separate, racy count query — the
    counts and the lines are always from one snapshot).
  - `lines[]` — every line in BOM order (`position, id`), each with `position`,
    `rawMpn`, the BOM hints (`manufacturerHint`, `descriptionHint`, `designatorHint`),
    `quantity`, `status`, `error`, the resolved `component`, and `offers[]`.
  - `offers[]` — **one per provider attempted**, each with `source`, `reason`,
    `currency`, `unitPrice`, `adjustedQty`, `stock`, `moq`, `leadTimeDays`,
    `priceBreaks`, `flags`, `isSelected`.
  - `component` — includes `primarySource` and `detailedDescription`.
- **Source of truth is the frozen `bom_quote_offers`**, joined via `bom_quote_lines`
  — **not** the `supplier_offers` cache — so a quote reproduces its original pricing.
- **Component fallback**: `line.componentId ?? firstOffer.componentId` — a `no_source`
  line has null on the line, but its frozen offers still carry the component id, so the
  part still renders.
- **`stock` may be `null`** (unknown) — the frontend must treat that as "unknown",
  distinct from `0`.
- **Polling**: the frontend polls this while enrichment runs; lines fill in as the
  worker settles them (one shot per line; no live push).

---

## 12. Manual offer selection (`PATCH …/lines/:lineId/selected-offer`)

- Body `{ offerId: <uuid> | null }`. Sets `bom_quote_lines.selected_offer_id`:
  - a `bom_quote_offers` id → that offer becomes the line's pick (`isSelected: true` in
    the read).
  - `null` → clears the pick; the line falls back to the client's active filter.
- **Best price / best lead time are frontend-only** — the read already returns every
  offer per line, so the UI sorts locally; no backend call. Only a **manual** pick is
  persisted (that's what "custom" means). Choosing any cell = leaving the auto filter.
- **Guards** (service):
  - the offer must belong to **this line** and the **caller's org** → else `404`.
  - an offer whose `reason` is **not null** (out_of_stock / not_found / no_price /
    error) is rejected `409` with that exact reason — only a priced offer is selectable.
  - a `qty_bumped_to_moq` / `insufficient_stock` offer is still `reason = null`, so it **is**
    selectable (it's a real, buyable price).
  - the line must have been quoted (a `bom_quote_lines` row exists) → else `404`.

---

## 13. Known gaps / deferred decisions (not bugs)

- **Mouser** is a single-variation adapter; full multi-variation mapping is a later step.
- **DigiKey product-level `UnitPrice` fallback was dropped** — a part whose variations
  carry no `StandardPricing` but has a product-level `UnitPrice` now resolves
  `no_price`. Rare (priced parts almost always have per-variation tiers).
- **Frontend responsibilities**: compare `adjustedQty × unitPrice` (not raw
  `unitPrice`) for best-price/totals; treat `stock: null` as unknown; enforce
  "selecting a cell switches that line to custom" for the filter UX.
- **No unit tests** for `selectVariation` yet (no test runner in the repo), and the
  whole variation path has not yet been validated by a live enrichment run — the
  `flags` enum-array insert and the `variations` jsonb round-trip through the cache are
  the two things a real run should confirm first.
```

