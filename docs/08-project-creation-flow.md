# Project Creation Flow — end to end, with corner cases

What happens from "user creates a project" to "a quote is on screen," and how each line is
enriched and priced. Covers the messy real-world cases: fake MPNs, out-of-stock parts, a
part only one supplier carries, and several others.

Tables in play (from `05-dbml-schema.dbml`): `cs_projects`, `bom_files`, `bom_line_items`,
`components`, `suppliers` + `supplier_price_cache`, `vendors` + `vendor_price_quotes`,
`bom_quote_requests` → `bom_quote_lines` → `bom_quote_offers`.

---

## The flow (one diagram, project → quote)

Project-level steps run **once**; the `FOR EACH BOM LINE` box is the loop body (resolve →
price → freeze/select) that repeats per line inside the single quote transaction. Legend:
**blue cylinder** = DB write (the table it touches); **purple** = a terminal state for the
line; diamonds = decisions. Corner-case numbers match the section below.

```mermaid
flowchart TD
    A["POST /projects<br/>name + link bom_files"] --> B[("INSERT cs_projects")]:::write
    B --> C["parse each bom_file<br/>updated_bom / extracted_bom"]
    C --> D[("MATERIALIZE bom_line_items<br/>raw_mpn · quantity · match_status = PENDING")]:::write
    D --> E[("INSERT bom_quote_requests<br/>status = PROCESSING")]:::write
    E --> Q1

    subgraph LOOP["FOR EACH BOM LINE — inside the quote transaction"]
        direction TB
        Q1{"in components?<br/>match by mpn_key"}
        Q1 -->|yes| PE
        Q1 -->|no| P["probe sources<br/>4 supplier APIs + vendor quotes"]
        P --> Q2{"probe<br/>result"}
        Q2 -->|"&ge;1 source has it"| CC[("CREATE components<br/>match_status = MATCHED")]:::write
        Q2 -->|"all APIs: not found"| NF["match_status = NOT_FOUND<br/>(corner 1)"]:::stop
        Q2 -->|"API error / timeout"| PN["match_status = PENDING<br/>retry later (corner 5)"]:::stop
        CC --> PE

        PE(["price it — per supplier, then vendors"])
        PE --> S{"supplier_price_cache<br/>hit &amp; fresh?"}
        S -->|"hit · corner 6 · no API call"| SH["use cached row"]
        S -->|"miss / expired"| SA["call supplier API"]
        SA --> SQ{"supplier<br/>has part?"}
        SQ -->|yes| SU[("upsert supplier_price_cache<br/>+ history · stock may be 0 · corner 2")]:::write
        SQ -->|no| SN["no cache row · corner 3"]
        PE --> V["vendor_price_quotes<br/>org &rarr; list · valid · corner 4"]
        SH --> COL(["candidate offers"])
        SU --> COL
        V --> COL

        COL --> Q5{"&ge;1 candidate<br/>offer?"}
        NF --> Q5
        PN --> Q5
        Q5 -->|no| LN[("INSERT bom_quote_lines<br/>line_status = NO_SOURCE · selected = NULL")]:::write
        Q5 -->|yes| LY[("INSERT bom_quote_lines + bom_quote_offers<br/>auto-select cheapest in-stock · SOURCED")]:::write
    end

    LN --> Z[("UPDATE bom_quote_requests<br/>COMPLETED · PARTIAL · FAILED + roll-up totals")]:::write
    LY --> Z
    Z --> SC["Quotations screen<br/>all lines: priced + not-found"]

    classDef write fill:#1f6feb,stroke:#0b3d91,color:#ffffff,font-weight:bold;
    classDef stop fill:#8250df,stroke:#5a32a3,color:#ffffff;
```

> Reading it: open the quote header **once** (`INSERT bom_quote_requests`), loop every BOM
> line through resolve → price → `INSERT bom_quote_lines` (+ `bom_quote_offers` when there are
> candidates), then finalize the header **once** (`COMPLETED` / `PARTIAL` / `FAILED`).
> `NOT_FOUND` and `PENDING` lines simply reach the `≥1 candidate?` check with zero offers, so
> they land on the `NO_SOURCE` line — no separate path.

---

## Corner cases

### 1. Fake MPN — not in DB, no supplier, no vendor  *(your case 1)*

The part exists nowhere. All four APIs return a definitive "not found."

| Table                  | Row? | Detail |
| ---------------------- | ---- | ------ |
| `components`           | ❌   | Never — not a confirmed real part (see `07-unresolved-mpns.md`). |
| `supplier_price_cache` | ❌   | No price to cache, no `component_id` to key it. |
| `bom_quote_offers`     | ❌   | Zero candidates → zero rows. |
| `bom_line_items`       | ✅   | `component_id = NULL`, `match_status = NOT_FOUND`, `raw_mpn` kept. |
| `bom_quote_lines`      | ✅   | `line_status = NO_SOURCE`, `selected_offer_id = NULL`. |

Quote header → `PARTIAL`. Screen shows "not found — check the part number." Other lines quote
normally.

### 2. Product out of stock — found, but `stock = 0`  *(your case 2)*

Out of stock is **not** no-source. The supplier knows the part and returns a **price**; only
stock is 0 (backorder / lead time applies).

- `supplier_price_cache` row **is** written, `stock_quantity = 0`, `lead_days` reflects the
  backorder.
- `bom_quote_offers` **is** frozen for it — it's a real, selectable offer.
- Line is `SOURCED`.

**Auto-select policy:** default to *cheapest **in-stock*** offer. An out-of-stock offer stays
visible and manually selectable, but isn't auto-picked **unless every offer for the line is
out of stock** — then pick cheapest and flag it backorder (so the line still gets a price
rather than silently becoming NO_SOURCE).

### 3. Found in one supplier, not the others  *(your case 3)*

Mouser has it; DigiKey / LCSC / Arrow don't. Completely normal.

- `supplier_price_cache` gets a row **only** for Mouser (the sources that lack it write
  nothing).
- `bom_quote_offers` gets fewer rows — just Mouser + any vendor quotes.
- Line is `SOURCED`; cheapest wins among whatever offers exist.

> A supplier that doesn't carry a part writes no cache row. If re-probing those empty
> suppliers every refresh ever gets expensive, add a per-`(supplier, component)` "not carried"
> marker later — but that's an optimization, not required now.

### 4. Found only via a vendor — no supplier API has it

An obscure or custom part no distributor carries, but a vendor quoted it (manual / RFQ).

- The **vendor quote itself confirms the part is real** → create the `components` row and
  `match_status = MATCHED`.
- `supplier_price_cache` → no rows. `bom_quote_offers` → only the vendor offer(s).
- Line is `SOURCED` with a single (vendor) candidate, which auto-wins.

### 5. Supplier API down / timeout — transient failure

Critical distinction: **"the API failed" ≠ "the part doesn't exist."** If we mark a line
`NOT_FOUND` because Mouser timed out, a real part vanishes from the quote.

- On error/timeout, the line stays `PENDING` (or keeps its last good data); set `last_tried_at`
  and **retry** later. Never flip to `NOT_FOUND` on a transient error.
- If *some* APIs answered and *some* errored, use what answered; the line can still be
  `SOURCED` (possibly with fewer offers) and re-enriched later.

### 6. Cache hit (fresh) — no API call at all

The happy fast path. The component exists and its `supplier_price_cache` rows are within TTL
(`expires_at > now`). We **reuse** cached pricing — no API calls, no history writes. This is
the shared-MPN dedupe: the 100th BOM with STM32 pays zero API cost.

### 7. Same MPN twice in one BOM (or across BOM files in the project)

Two BOM lines, same part (often different designators, sometimes different qty).

- Two `bom_line_items` rows, **both** pointing at the **same** `components` row.
- Each gets its own `bom_quote_lines` + frozen `bom_quote_offers` (their quantities, hence
  break tiers, may differ).
- Pricing is fetched **once** (second line reuses the fresh cache). We do **not** silently
  merge the two lines — quantities and designators are per-line facts.

### 8. In stock but not enough / MOQ above required quantity

Need 100; supplier has stock 40, or MOQ is 500.

- Still a real offer → frozen, line `SOURCED`.
- Flag it: `stock_quantity < required` (partial) and/or `moq > required`. `extended_price`
  should reflect the **billable** quantity (MOQ if MOQ > required), so the total isn't
  understated.
- Surfaced on the screen as a warning, not a blocker.

### 9. Currency mismatch across offers (USD vs CNY)

LCSC bills CNY, others USD. "Cheapest" is meaningless until normalized.

- Each offer keeps its **native** `currency` (frozen as-is).
- Auto-select and totals convert to the quote's presentation currency via an FX rate at
  selection time. Store the converted `landed_cost` on the frozen offer so the comparison is
  reproducible later even if FX moves. (FX table is "still open" in the schema notes.)

### 10. Obsolete / end-of-life part

Component found, but `lifecycle_status` is `obsolete` / `nrnd`.

- Still priced and quoted (buyers often still need EOL parts).
- Flag from `components.lifecycle_status` so the screen can warn "NRND — last-time-buy."
- Optionally deprioritize in auto-select; don't hide it.

### 11. Bad BOM data — missing quantity, or ambiguous manufacturer

- **Missing / zero quantity:** can't compute `extended_price`. Keep the line, mark it a
  data-quality issue (needs a quantity), don't freeze a meaningless offer.
- **Ambiguous manufacturer:** the same MPN string maps to multiple manufacturers and the BOM
  gave no `manufacturer_hint`. Since `mpn_key = manufacturer + mpn`, guessing risks matching
  the wrong part. Prefer surfacing "confirm manufacturer" over silently picking one.

---

## Outcome matrix

| Case | components | supplier_price_cache | bom_quote_offers | bom_quote_lines.line_status | match_status |
| ---- | ---------- | -------------------- | ---------------- | --------------------------- | ------------ |
| Real, in stock, multi-supplier | ✅ | ✅ (n rows) | ✅ (n+vendors) | SOURCED | MATCHED |
| 1. Fake MPN | ❌ | ❌ | ❌ | NO_SOURCE | NOT_FOUND |
| 2. Out of stock | ✅ | ✅ (stock 0) | ✅ | SOURCED | MATCHED |
| 3. One supplier only | ✅ | ✅ (1 row) | ✅ (1+vendors) | SOURCED | MATCHED |
| 4. Vendor only | ✅ | ❌ | ✅ (vendor only) | SOURCED | MATCHED |
| 5. API transient fail | maybe | maybe | maybe | (retry) | PENDING |
| 6. Cache hit | ✅ (existing) | ✅ (reused) | ✅ | SOURCED | MATCHED |
| 7. Duplicate MPN | ✅ (shared) | ✅ (fetched once) | ✅ (per line) | SOURCED | MATCHED |

**Quote header status:** `COMPLETED` if every line is `SOURCED`; `PARTIAL` if any line is
`NO_SOURCE`; `FAILED` only on a hard error or zero sourced lines. Totals always sum the
`SOURCED` lines, so a `PARTIAL` quote never shows a silently-wrong price.
