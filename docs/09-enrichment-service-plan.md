# Enrichment Service — Plan (for review)

The enrichment service is the orchestration the worker runs **per BOM line**: resolve
the part, decide per provider whether to reuse cache or call the API, gather every
provider's outcome (never abort on one failure), write confirmed data to the cache,
freeze the immutable per-provider snapshot, and settle the line's queue status.

This doc is the plan to review before code. `?` marks an open question for you.

---

## 1. Concurrency & scheduling model

**Recommended: 1 worker × batch 20 (a ~20-line concurrency ceiling).** A single worker
loop claims up to 20 lines with `FOR UPDATE SKIP LOCKED` and processes them concurrently
(`Promise.allSettled`) — one batch of 20 in flight at a time.

Why one worker (not several): in a **single Node process**, one worker already runs its
whole batch concurrently, so "1 × 20" and "5 × 4" put the same 20 lines in flight for the
same throughput — the **rate limiter** paces the API calls either way. Extra loops just
add coordination for no gain. Multiple workers earn their keep only across **separate
processes/instances** (horizontal scale), where SKIP LOCKED lets them share the queue
with zero coordination — a no-code-change upgrade later.

Throughput is set by the **per-provider rate limiter**, not the concurrency ceiling.
Every *uncached* line calls both providers, so **Mouser (28/min) caps uncached throughput
at ~28 new MPNs/min**; **DigiKey (120/min)** has 4× the headroom. Cache hits (most lines,
after warm-up) bypass the limiter entirely (DB-only, fast).

**Recommended settings (all code constants / tunable):**

| Setting | Value | Why |
| --- | --- | --- |
| Workers | **1** | one batch already runs concurrently; scale out by process, not loop |
| Batch size | **20** | ~20-line ceiling; keeps the Mouser limiter saturated |
| DB pool `max` | **20** (up from 10) | serve ~20 lines' DB ops + request traffic |
| DigiKey rate limit | **120 / min** | token bucket, per provider |
| Mouser rate limit | **28 / min** | the real throughput bottleneck for new MPNs (2 under the ~30 ceiling for throttle headroom) |

**Throughput reality:** a fresh 300-line BOM where every line is uncached and needs both
providers is **Mouser-bound at ~28/min ⇒ ~11 min minimum** — no number of workers or
batch size beats Mouser's limit. Cache hits and DigiKey-only lines are much faster, so
real BOMs finish sooner.

**Wake: interval polling (decided for MVP).** The worker uses the generic queueWorker's
timer loop: when idle it re-checks the queue every `POLL_INTERVAL_MS` (a few seconds);
when it claims rows it drains back-to-back with no wait. Simple and good enough now.

Two timers:
- **Poll** (`POLL_INTERVAL_MS`, e.g. 3s): claim a batch; if empty, sleep, then retry.
- **Crash sweep** (e.g. every 2–5 min): `sweepStale` reclaims `fetching` rows a dead
  worker abandoned.

> **Q1 — decided: interval polling for now.** Future upgrade (no schema change):
> **LISTEN/NOTIFY** — the enqueue issues `NOTIFY bom_line_items_new` on commit, one
> dedicated connection `LISTEN`s and wakes the worker instantly (zero idle polling, lower
> latency). Add when idle-poll latency or DB chatter becomes a concern.

**Batch → parallel lines → parallel providers.**
- A worker claims up to `BATCH_SIZE` (20) lines and processes them **concurrently**
  (`Promise.allSettled`), so one slow line never blocks the batch.
- Within one line, the configured providers are called **in parallel**
  (`Promise.allSettled`), so a line's latency ≈ the slowest provider, not the sum.

**Bounded concurrency (backpressure).** With 1 × 20 = ~20 lines in flight, each doing DB
reads + up to 4 provider calls + a freeze transaction, two throttles keep it smooth:
- a **per-provider rate limiter** (token bucket): **DigiKey 120/min, Mouser 28/min** —
  the *primary* protection, because the limit is about req/min, not concurrency. Cache
  hits bypass it (no API call).
- the **DB pool at `max: 20`** — sized to the ~20-line ceiling (most lines wait on an API,
  not holding a connection; freezes are short transactions).

**DigiKey token race (single-flight).** Concurrent lines all call `getToken()`. If the
cached token is expired, N callers would each fire a token request at once (race +
wasted auth calls + possible rate-limit). Fix: **single-flight** — the first caller
starts the token fetch and stores the *in-flight promise*; everyone else `await`s that
same promise instead of starting their own. Implemented in `digikey.ts`:

```
if (tokenCache fresh) return tokenCache.token;
if (inFlightToken) return inFlightToken;          // someone's already fetching
inFlightToken = fetchToken().finally(() => inFlightToken = undefined);
return inFlightToken;
```

This makes the token cache safe under parallelism with no locks.

---

## 2. Per-line flow (`enrichLine`)

```
enrichLine(line):
  mpnKey       = normalizeMpn(line.rawMpn)
  component    = catalog.findComponentByMpnKey(mpnKey)          // may be undefined
  freshOffers  = component ? catalog.findFreshOffers(component.id) : []
  freshBySource= index freshOffers by source                    // e.g. { digikey: row }

  providers = getConfiguredProviders()                          // [digikey, mouser, ...]

  // Per-provider: reuse fresh cache OR call the API. THIS is the fix for the
  // "found cache for X but there are N providers" bug (see §3).
  outcomes = await Promise.allSettled(providers.map(p =>
     freshBySource.has(p.source)
       ? cachedOutcome(freshBySource.get(p.source))   // reconstruct result, NO API call
       : p.fetch(line.rawMpn)                          // API call -> ProviderResult
  ))
  // outcomes[i] = { source, reason, component?, offer? } for provider i

  // Resolve/create the catalog component (see §4)
  // Upsert freshly-fetched priced/out_of_stock offers into supplier_offers
  // Build one bom_quote_offers row per provider outcome (with reason)
  // freezeQuote(...) on terminal states
  // settle the line (see §5)
```

---

## 3. Per-provider cache resolution — the "partial cache" fix

**Your edge case (correct):** if we did "any fresh cache exists → skip fetching and
freeze only what's cached," a part cached only for DigiKey would freeze a **DigiKey-only**
quote and silently drop Mouser. Wrong.

**Fix:** the cache check is **per provider**, not per component. For each configured
provider independently:
- fresh cached offer exists for `(component, provider)` → **reuse it**, no API call;
- otherwise → **call that provider's API**.

So the frozen snapshot always covers **all configured providers** — a mix of cached and
freshly-fetched. Nothing is dropped.

Reconstructing a `cachedOutcome` from a `supplier_offers` row: `reason = stock > 0 ?
null (priced) : out_of_stock`; the offer fields come from the cached row; the component
is the already-resolved `components` row (a cache row only exists if the component does).

Note: the cache only stores `priced` / `out_of_stock`. So a provider with **no** cache
row is genuinely "not fetched recently" → we fetch it (it may now be not_found or error).
Errors and not-founds are never cached, so they don't poison future runs.

---

## 4. Resolving / creating the component (incl. "DigiKey fails")

The catalog row is filled by the **first provider, in preference order (DigiKey →
Mouser → …), that returned real data** (`priced` or `out_of_stock`), *not* necessarily
DigiKey:

- **Component already in DB** (cache path or prior enrichment) → keep it. We do **not**
  overwrite its description on a plain cache hit (decided, §7 Q4); only a fresh fetch from
  the owning provider (a cache miss) refreshes it.
- **Not in DB** → `owner = first outcome with component data in preference order`. Upsert
  (create) the component from `owner`, set `primary_source = owner.source`.
- **No provider returned data** → no component this run (see settle §5).

**Your question — "what if DigiKey API fails, how do we fill `components`?"**
DigiKey's outcome is `{ reason: 'server_error' | 'timeout' | ... }` with **no** component
data. So the owner becomes the **next** successful provider (Mouser). The component is
filled from Mouser (`primary_source = 'mouser'`, less-rich fields — no
`detailedDescription`, etc.), and DigiKey's snapshot row carries `reason = <error>`. If
**every** provider fails, we can't fill the component at all → the line is a transient
failure and retries (it is **not** `no_source` — an errored provider might carry the
part). Once DigiKey works on a later attempt/refresh, its richer data can take over.

All `bom_quote_offers` rows for the line get `component_id = component.id` when a
component was resolved (even the errored provider's row — same MPN line), or `null` when
none was.

---

## 5. Settle decision (what the worker does after `enrichLine`)

Let: **hasOffer** = ≥1 outcome is `priced` or `out_of_stock` — a real offer, cached fresh
**or** freshly fetched; **allNotFound** = every outcome's reason is `not_found`;
**anyTransient** = any reason ∈ {auth_error, token_error, rate_limited, server_error,
timeout}. Note `hasOffer` ⇒ a component is resolved (a priced/out-of-stock outcome carries
it, or it already existed for the cached offer), so `markSourced` always has a component_id.

| Situation | Freeze snapshot? | Line status |
| --- | --- | --- |
| `hasOffer` | **Yes** — all provider rows | `sourced` |
| `!hasOffer` && `allNotFound` | **Yes** — the not_found rows | `no_source` |
| `!hasOffer` && `anyTransient`, **attempts < cap** | **No** (stays pending) | `requeue` → `pending` |
| `!hasOffer` && `anyTransient`, **attempts ≥ cap** | **Yes** — the error rows | `failed` |

`sourced` keys on **offer data present this run**, NOT merely on the component already
existing — otherwise a component whose cache has expired and whose providers all error
*now* would freeze as "sourced" with no prices instead of retrying for fresh ones.
Out-of-stock counts as sourced (the cell shows "out of stock", no price).

The worker **freezes the snapshot first, then sets the line status** — never the reverse:
a crash between the two self-heals (freeze is idempotent, `sweepStale` reclaims the still
-`fetching` row), and the quotations screen only reads `last_enriched_at`-settled lines,
so a frozen-but-not-yet-settled line is simply invisible until the status flips.

Rationale: freeze only on **terminal** states so the admin grid can show every cell
(including "Component not found" for `no_source` and "Server Error" for `failed`). A line
still retrying stays `pending` (screen shows it in progress), un-frozen, so a later
attempt can freeze the real result.

---

## 6. Edge cases (the full list)

1. **Fake / typo MPN** — all providers `not_found` → `no_source`; freeze not_found rows
   so each cell shows "Component not found".
2. **Out of stock** — provider returns `out_of_stock` (price may exist, stock 0). Cached
   (it's real data) and frozen with `reason = out_of_stock`. Not auto-picked later.
3. **One provider has it, others don't** — per-provider outcomes differ; freeze all;
   component from the one(s) that have it.
4. **Transient provider error** — snapshot `reason = <code>`, **not cached**; line still
   `sourced` if another provider gave data; only retried as a whole if *no* provider gave
   data.
5. **DigiKey fails, Mouser has it** — component filled from Mouser; DigiKey row = error.
   (§4.)
6. **All providers error** — no component, no data → transient → `requeue` (or `failed`
   at cap). **Not** `no_source`.
7. **Partial cache (cache for X of N providers)** — per-provider check: reuse X, fetch
   the rest, freeze all N. (§3.)
8. **DigiKey token race** — single-flight token acquisition. (§1.)
9. **Duplicate MPN within one batch** — two lines, same MPN, processed concurrently:
   both call the APIs (redundant) and both upsert the component. `mpn_key` upsert makes
   the write safe (one inserts, other updates); the redundant API calls are wasteful.
   Decided (§7 Q5): **accept for MVP** — the cache absorbs it after the first line.
10. **Same MPN across two workers** — same as #9 across processes; upsert still safe;
    accepted for MVP.
11. **Component exists but cache stale** — per-provider fetch refreshes each stale
    provider's cache; the component description is refreshed then too (cache miss runs
    `upsertComponent`), but not on a plain cache hit (§7 Q4).
12. **Worker crash mid-fetch** — `sweepStale` reclaims the `fetching` row; freeze is
    idempotent (delete-then-insert) and `bom_quote_lines` is `UNIQUE(bom_line_item_id)`.
13. **Sweep reclaims a still-running line (double-process)** — mitigated by the fetch
    timeout (memory note) + idempotent freeze + the unique constraint. Wasted work, not
    corruption.
14. **No providers configured** — the worker isn't started (server guard); lines stay
    `pending` until keys are set + restart. No line is falsely marked `no_source`.
15. **Provider returns `priced` but no `unit_price`** — still treated as data (reason
    null); the cell shows whatever fields exist. Rare; the mapper already guards.
16. **Currency differs across providers (INR/USD)** — each offer stored in native
    currency; no cross-currency comparison yet (auto-pick deferred).
17. **Rate limited (429)** — `reason = rate_limited` (transient) → retry next pass. No
    backoff yet; `?` could add exponential backoff later if it recurs.
18. **Re-source / refresh** — decided **one-shot per line** on project creation (§7 Q3).
    A refresh path (open old project → re-source stale lines at the 5-day TTL) is additive
    later since the freeze is already idempotent.

---

## 7. Decisions

- **Q1 — Idle wake:** ✅ **interval polling** for MVP (the queueWorker timer). LISTEN/NOTIFY
  is a future, no-schema-change upgrade when idle latency / DB chatter matters.
- **Q2 — Concurrency/limits:** ✅ **1 worker × batch 20** (~20-line ceiling), **pool 20**,
  per-provider rate limiter — **DigiKey 120/min, Mouser 28/min**.
- **Q3 — Refresh:** ✅ **one-shot enrichment per line** for now. Re-source-on-open at the
  5-day TTL comes later (the freeze is already idempotent, so it's additive).
- **Q4 — Component refresh:** ✅ **leave the component as-is on a cache hit** — a cache hit
  makes no API call, so there's no fresh data to apply; the description refreshes on the
  next cache-miss (TTL expiry) when `upsertComponent` runs.
- **Q5 — Batch dedup:** ✅ **accept redundant calls for now** (no in-batch dedup). The
  cache absorbs duplicates after the first line; revisit only if it wastes rate-limit
  budget.
```
