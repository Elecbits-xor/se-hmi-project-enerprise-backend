# Variation-aware pricing — plan

## 1. Problem

DigiKey (and Mouser) return a part as several **variations** — one per packaging
(Cut Tape, Tape & Reel, Tray…), each with its **own** `MinimumOrderQuantity`,
stock, and price-break tiers. Today `mapOffer` takes `ProductVariations[0]` and
freezes that as the offer. That is wrong: the first variation can be a Tray with
MOQ 2000, so a line asking for qty 5 gets tray pricing it can't actually buy.

We need to pick the variation that fits the **line's quantity** and price it at
that quantity — and do so without breaking the `supplier_offers` cache.

## 2. Core decision — where selection lives

Selection is **quantity-dependent**, but `supplier_offers` is a per-`(component,
source)` cache shared by every line regardless of quantity. So we cannot cache a
pre-selected variation (two lines with the same MPN but different quantities would
read each other's wrong price).

**Decision:** the cache stores **all normalized variations**; the per-line
selection runs in the **enrichment service** (a pure function), on both the
fresh-fetch path and the cache-hit path. Providers stop pre-selecting.

```
provider.fetch(mpn) ─► variations[]  ──(cache)──►  supplier_offers.variations (jsonb)
                                                          │
                              per line: selectVariation(variations, line.quantity)
                                                          │
                                          selected offer + adjustedQty + flags
                                                          │
                                                   bom_quote_offers (frozen)
```

## 3. Types (`providers/types.ts`)

- New `NormalizedVariation`:
  ```ts
  interface NormalizedVariation {
    supplierPartNumber?: string;
    packaging?: string;
    moq?: number;
    stock?: number;
    priceBreaks?: PriceBreak[]; // sorted asc by qty
    currency?: string;          // see Q4
  }
  ```
- `ProviderResult` carries `variations: NormalizedVariation[]` instead of a single
  `offer`. `component` stays. `raw` stays (provenance).
- New `OfferFlag` union + `OFFER_FLAGS = ['moq_adjusted', 'insufficient_stock']`.
- **Lead time is product-level, not per-variation** (DigiKey `ManufacturerLeadWeeks`
  is on the product), so `leadTimeDays` stays on the offer / `ProviderResult`, NOT
  inside `NormalizedVariation` — don't mis-model it as varying by packaging.

## 4. Selection algorithm (pure fn, enrichment service)

Input: `variations[]`, `qty`. Output: a selected offer +
`adjustedQty` + `flags[]`.

1. Drop variations with no usable pricing (empty/zero breaks).
2. `eligible = variations where MOQ ≤ qty`.
3. If `eligible` non-empty:
   - `effectiveQty = qty` (≥ MOQ by construction).
   - For each, unit price = the tier with the **highest `BreakQuantity ≤
     effectiveQty`** (breaks sorted first).
   - Pick the **lowest** unit price. Tiebreak: more stock, then lower MOQ.
   - If chosen variation's `stock < qty` → flag `insufficient_stock`.
4. If `eligible` empty (all MOQ > qty):
   - Pick the **lowest-MOQ** variation; `adjustedQty = its MOQ`; flag
     `moq_adjusted`; price at `effectiveQty = adjustedQty`.
   - If `stock < adjustedQty` → also flag `insufficient_stock`.
5. Missing fields: `MOQ` undefined → treat as 1; `stock` undefined → fall back to
   product-level `QuantityAvailable` (see Q3).
6. No variations at all / none priced → no-price outcome (see Q1).

`adjustedQty` defaults to the line qty when no adjustment happened.

**`reason` vs `flags` boundary** (they are not the same axis):
- `reason = out_of_stock` **only** when the selected variation's stock is truly `0`.
- stock `> 0` but `< effectiveQty` → `reason = null` (priced) **plus** the
  `insufficient_stock` flag. Insufficient ≠ out-of-stock.
- `moq_adjusted` is always just a flag; the part is still priced/`sourced`.

## 5. Schema / migrations

**`supplier_offers`** — drop the per-variation columns, add the set:
- remove: `unit_price`, `price_breaks`, `stock`, `moq`, `packaging`,
  `supplier_part_number`.
- add: `variations jsonb` (array of `NormalizedVariation`).
- keep: `id`, `component_id`, `source`, `currency`, `raw`, `fetched_at`,
  `expires_at`.

**`bom_quote_offers`** — this is the per-line, **per-provider** frozen snapshot, so
it keeps the selected scalar fields and gains:
- add: `adjusted_qty integer`, `flags` (text[] or `offer_flag` enum array — see Q2).

`adjusted_qty` and `flags` are **per provider**, not per line: each provider (and
its chosen variation) can bump to a different MOQ / hit a different stock limit, so
they belong on the offer row — never hoisted to `bom_line_items` / the quote line.

New `OFFER_FLAGS` constant; pg enum `offer_flag` if we type the array.

## 6. Provider layer

- **DigiKey**: replace `mapOffer` with `mapVariations(product)` — map every
  `ProductVariations[]` entry to `NormalizedVariation`, sort each variation's
  breaks. Drop the "first variation" shortcut + its TODO. `fetch(mpn)` signature
  unchanged (no qty needed — selection is downstream).
- **Mouser**: return its break/MOQ/stock data in the same `NormalizedVariation`
  shape (usually a single variation) so both providers feed one selector. Its fields
  differ and must be mapped explicitly — MOQ from `Min`/`Mult`, stock from
  `AvailabilityInStock`/`Availability`, tiers from `PriceBreaks` — not assumed to
  match DigiKey's shape.

## 7. Enrichment / freeze

- Cache read returns `variations`; fresh fetch returns `variations`. Both go
  through `selectVariation(variations, line.quantity)`.
- **Rewrite the cache mappers**: `toOfferInsert` writes the `variations` jsonb (not
  the removed scalar columns); `fromCache` reconstructs `variations[]` from the
  cached row (no longer a single offer). The `(component, source)` upsert target is
  unchanged.
- **Caching predicate changes.** Today we cache only `priced`/`out_of_stock`. Since
  stock/price are now quantity-relative, cache the **variation set whenever the part
  is real** (has variations), decoupled from any one line's per-qty outcome — else a
  part that's out-of-stock at qty 5 but stocked at qty 2000 is wrongly left uncached.
  Errors / not-found still don't cache.
- The `reason` classification is derived from the **selected** variation per the
  §4 boundary (stock 0 → `out_of_stock`; stock < qty → priced + flag), not `[0]`.
- **Settle rule unchanged in spirit**: `sourced` still means the selected variation
  is a real offer (priced or out_of_stock this run); a real-but-MOQ-adjusted part is
  still `sourced`. Confirm `hasOffer` reads the selected variation, not raw `[0]`.
- Freeze selected `unitPrice/stock/moq/packaging/priceBreaks/supplierPartNumber`
  + `adjustedQty` + `flags` (+ product-level `leadTimeDays`) into `bom_quote_offers`.

## 8. Response / DTO / docs

- Add `adjustedQty` and `flags` to the quotation `offers[]` (schema, read query,
  DTO). Swagger regenerates from the Zod change.
- **Downstream comparison must use `adjustedQty`.** The frontend best-price /
  best-lead-time views and any line total compare `adjustedQty × unitPrice`, not raw
  `unitPrice` — a provider forced to a higher MOQ is not cheaper just because its
  per-unit tier looks lower. (Ties to Q6.)

## 9. Testing

- `selectVariation` is a pure function with many branches — give it a unit-test
  table: eligible/none-eligible, unsorted breaks, tier-at-qty, tiebreaks (stock then
  MOQ), missing MOQ/stock, MOQ-adjusted, insufficient-stock, no/empty variations,
  and the `reason`-vs-`flags` boundary cases.

## 11. Decisions (locked)

1. **No priced variation** → add a new terminal `no_price` reason. Component still
   resolved (make/description show); counts as "no usable offer" (not `sourced`).
2. **`flags` storage** → typed `offer_flag` pg-enum, stored as an array.
3. **Missing stock** → treat as `0`.
4. **Currency** → offer/row level (NOT per variation).
5. **Price-vs-availability** → prefer the in-stock variation over a cheaper
   out-of-stock one.
6. **MOQ-adjusted basis** → downstream totals/best-price use `adjustedQty`.
7. **Existing cached rows** → will be deleted manually; no data migration.
8. **Scope** → DigiKey full logic now; Mouser gets only a minimal single-variation
   adapter so the pipeline compiles, full Mouser logic later.

`adjustedQty` is **kept** (not dropped). Flags: `moq_adjusted`, `insufficient_stock`.

## 10. Open questions to confirm

1. **No priced variation** (part real but no variation has pricing, or
   `ProductVariations` empty): return it as existence-only (component set, no
   offer, `reason = null`?) or a distinct outcome? We have no `no_price` reason
   code today — add one, or reuse `not_found`, or freeze a priced=null offer?
2. **`flags` storage**: Postgres `text[]` (simple) vs a typed `offer_flag` pg-enum
   array (validated, consistent with how we did `offer_source`)? I lean enum-array.
3. **Stock source**: if a variation's `QuantityAvailableforPackageType` is missing,
   fall back to the product-level `QuantityAvailable`, or treat missing as 0?
4. **Currency per variation vs per offer**: DigiKey returns one currency for the
   product (`SearchLocaleUsed.Currency`). Keep currency at the offer/row level, or
   store per variation? (I'd keep it row-level unless variations can differ.)
5. **Price-vs-availability precedence**: when the cheapest eligible variation is
   out of stock but another eligible one has stock — do we (a) still pick cheapest
   and flag `insufficient_stock`, or (b) prefer the in-stock one even if pricier?
6. **MOQ-adjusted pricing basis**: when qty is bumped to MOQ, do totals/best-price
   downstream use `adjustedQty` (I assume yes — the buyer must purchase MOQ)?
7. **Existing cached rows**: after the `supplier_offers` restructure, old cached
   rows are incompatible — OK to let them expire / clear the cache table as part
   of the migration (it's a rebuildable cache)?
8. **Scope**: do we ship this for DigiKey first and bring Mouser to parity in the
   same change, or DigiKey-only now and Mouser next?

