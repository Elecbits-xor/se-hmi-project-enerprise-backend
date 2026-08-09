# Payments, Orders, Proforma (PI) & Tax Invoicing — architecture & plan

> **Terminology:** the pre-payment document **we generate and give the customer** is a
> **Proforma Invoice (PI)** — modelled as an `invoices` row with `type = proforma`. A
> *Purchase Order (PO)* is the customer's *own* document issued **to us**, and is only
> relevant if we later let customers upload theirs (open question). Everywhere below,
> the platform-issued pre-payment doc is the **PI**, and the post-payment GST document is
> the **tax invoice**.

Design for Razorpay checkout plus the commercial documents around it (order, purchase
order, GST tax invoice, refunds/credit notes). Built to be **provider-agnostic**,
**multi-service**, and **hybrid-project ready** from day one.

Scope now: **component-sourcing checkout only**. Designed so PCB fab / PCB assembly — and
**hybrid projects that mix them** — can be added later **without changing the payment
core**: a new service = a fulfilment handler + one registry entry.

House conventions: functions + DI (no classes), DB only via repositories, a provider
seam like `DbClient`, Zod at the boundary, `audit_log` on every state change,
transactional mutations, Drizzle schema + migrations, amounts in **integer minor units
(paise) — never floats**.

---

## 0. Answers to the key questions (read first)

**Q. Can this handle hybrid projects (component sourcing + PCB fab + assembly as ONE
project) later, without redesign?**
Yes — because payments attach to a **unified `orders` record**, not to a service. An
order holds `order_items`, each tagged with a `service_type`. A hybrid project produces
**one order** with mixed-service items → **one PI, one payment, one tax invoice**. On
payment, fulfilment iterates the items and dispatches each to its service's handler. The
payment core never changes; a new service just registers a fulfilment handler. Crucially,
this works **even though a hybrid-project table doesn't exist yet** — `orders.project_id`
is a nullable link, so the commercial layer is decoupled from how projects are modelled.

**Q. Should a payment be connected to a project?**
Not directly. `payment → order → project`. The **order** carries `project_id` (nullable);
payments stay project-agnostic. This keeps payments generic, lets one project have
several orders over time (re-checkout / phased), and supports orders spanning a hybrid
project's services.

**Q. Do we need the user's address?**
Yes. For a GST tax invoice we need the buyer's **billing address + GSTIN**, and for
component sourcing a **shipping address** (parts ship somewhere). The buyer's state is the
**place of supply**, which decides IGST vs CGST+SGST. Addresses are **snapshotted onto the
order/invoice** so a later edit to the org's address can't alter an issued document.

**Q. Will the payment link expire?**
Yes. An order has `expires_at`; a payment attempt after expiry is rejected and the user
must re-checkout (which mints a fresh Razorpay order at the then-current amount). This
stops anyone paying a stale total.

**Q. PI before payment? Tax invoice after?**
Yes. A **Proforma Invoice (PI)** — an `invoices` row with `type = proforma` (its own
number + PDF) — is generated when the order is placed, **before** payment. A **GST tax
invoice** (`type = tax_invoice`, separate sequential series + PDF) is generated **on
successful payment**. Refunds generate **credit notes**. All numbers come from an atomic
`number_sequences` table (see §9) so they're gap-free and collision-free.

Note the document counts when paying in parts: **one PI and one tax invoice per order**,
but **one receipt per payment part** (4 parts → 4 receipts). Receipts acknowledge money
received and are persisted server-side for a stable, auditable number (see §4.12), not
generated on the frontend.

**Q. Can the user pay step by step instead of the full amount at once (esp. for hybrid)?**
Yes — via an **installments/milestones** layer. An order has **one or more
`order_installments`**, and a **payment settles one installment**, not the whole order. A
full payment is simply an order with a single 100% installment; step-by-step is N
installments. This covers both **financial splits** (30% advance / 70% on completion) and
**service-phase milestones** (pay component sourcing now, PCB fab later) — the latter is
how a hybrid order is naturally paid in stages. The order tracks `amount_paid`, moves
through `partially_paid → paid`, and fulfilment runs **per settled installment** (paying
the sourcing milestone fulfils only its items). See §2.5 and §4.5.

---

## 1. Domain model — the layers

```
 project (cs_projects today; hybrid projects later)
    │  (nullable link)
    ▼
 orders ───────────────────────── the commercial record (payable; PI + tax-invoice target)
    │        │              │
 order_items │              │      one row per billable line, each tagged service_type
    │        │              │
    │     payments ── payment_events / refunds     (money movement; provider-agnostic)
    │        │
 invoices ── invoice_items ── credit_notes         (GST tax documents)
    │
 fulfilment: per order_item.service_type → the service's handler
```

Four planes, each with one responsibility:

1. **Commercial** (`orders`, `order_items`) — what is being bought, for how much, by whom,
   shipped where. The single **payable**. Cross-service and hybrid-capable.
2. **Money** (`payments`, `payment_events`, `refunds`) — provider-agnostic payment
   mechanics behind a `PaymentProvider` seam (Razorpay today).
3. **Tax documents** (`invoices`, `invoice_items`, `credit_notes`) — GST-compliant,
   separately numbered, immutable once issued.
4. **Fulfilment** — per service. Component sourcing reuses existing quote data; future
   services add their own detail tables. Dispatched by `service_type` after payment.

Supporting: `number_sequences` (atomic doc numbering), `billing_profiles` + `addresses`
(buyer identity/GSTIN, snapshotted onto orders/invoices).

---

## 2. How hybrid & multi-service works (the core scalability claim)

- **Checkout** builds an `order` and asks each participating service to contribute
  `order_items` (amount, HSN, qty, description) via its `CheckoutContributor`.
- **One payment** pays the whole order (single or hybrid).
- **On `captured`**, fulfilment iterates `order_items` and calls
  `FULFILMENT[item.service_type].fulfil(item.ref_id)` — idempotently. A hybrid order fans
  out to component-sourcing + fab + assembly handlers automatically.
- **Adding a service** = implement its `CheckoutContributor` + `FulfilmentHandler`,
  register both in a **total `Record<ServiceType, …>`** (won't compile until registered,
  same guarantee as the projects `SOURCE_FACTORIES`). Payment/order/invoice code is
  untouched.

```ts
type ServiceType = 'component_sourcing' | 'pcb_fab' | 'pcb_assembly';

interface CheckoutContributor { buildItems(ctx): Promise<OrderItemDraft[]>; }
interface FulfilmentHandler   { fulfil(refId): Promise<void>; unfulfil(refId): Promise<void>; }

const CHECKOUT: Record<ServiceType, (db) => CheckoutContributor> = {
  component_sourcing: createCsCheckoutContributor,
};
const FULFILMENT: Record<ServiceType, (db) => FulfilmentHandler> = {
  component_sourcing: createCsFulfilmentHandler,
};
```

---

## 2.5 Partial / step-by-step payments (installments & milestones)

The payable granularity is the **installment**, not the order. Every order has **≥1
`order_installments`** row; a **payment settles exactly one installment**. This makes the
"full payment" and "pay in stages" cases the *same* code path — full payment is just a
one-installment order.

Two flavours, one table:

- **Financial installments** — split the total by percentage/amount (e.g. 30% advance,
  70% on completion). Installments are pure money splits over the *same* items, so this
  is exactly how a **single service** is paid in parts — e.g. a component-sourcing order
  paid as advance + balance. Fulfilment timing is a per-service business rule: fulfil on
  full payment, OR let the advance start the work and require the balance before
  dispatch/release. The schema supports either — it's policy, not structure.
- **Service-phase milestones** — one installment per service stage; each installment is
  linked to the `order_items` it covers (via `order_items.installment_id`). Paying the
  "component sourcing" milestone fulfils **only** its items; PCB fab stays awaiting its
  own installment. This is the natural staged flow for a **hybrid** order.

Rules:
- `Σ order_installments.amount == orders.total_amount` (validated at order creation).
- `orders.amount_paid` = Σ settled installments; status walks
  `awaiting_payment → partially_paid → paid` (all installments settled) `→ fulfilled`.
- The double-payment guard (partial-unique index) moves to **per installment** — one
  active payment per installment, so different installments can each have a live payment
  but one installment can't be double-paid.
- **Each settled installment gets its own receipt** (§4.12); the order still has a single
  tax invoice (issued at supply / full payment). Pre-supply advances may use an *advance
  receipt* voucher — see the GST note in §7.
- Sequence enforcement (must pay installment 1 before 2) is a per-schedule flag, not
  hard-wired — milestones may be independent, advances are usually ordered.

**The user picks the split at checkout** (e.g. 30/70, 40/60, or 100%) — the payload's
`installments` array is user-supplied, not a fixed platform template; `100%` is just the
single-installment case. Regardless of the number of parts, the order still yields **one
PI and one tax invoice**, with **one receipt per part** (decisions §13).

---

## 3. Provider seam — `PaymentProvider`

Razorpay behind an interface (like `DbClient` hides Drizzle). New/alternate provider =
one new file.

```ts
interface PaymentProvider {
  createOrder(input: {
    amount: number; currency: string; receipt: string;
    notes?: Record<string, string>; idempotencyKey: string;
  }): Promise<{ providerOrderId: string; expiresAt?: Date }>;
  verifyCallbackSignature(orderId: string, paymentId: string, signature: string): boolean;
  verifyWebhookSignature(rawBody: string, signature: string): boolean;
  fetchPayment(providerPaymentId: string): Promise<ProviderPayment>; // reconciliation
  refund(providerPaymentId: string, amount: number, idempotencyKey: string): Promise<ProviderRefund>;
}
```

---

## 4. Database schema

All money columns are `integer` **paise**. Tax rates are stored as **basis points**
(`1800` = 18%) to stay integer. Every mutable document snapshots what it needs so history
can't drift.

### 4.1 `number_sequences` — atomic, gap-free document numbers

| column | type | notes |
|---|---|---|
| `id` | uuid pk | |
| `org_id` | uuid null | null = global series; set = per-org series |
| `kind` | enum(`order`,`proforma`,`invoice`,`receipt`,`credit_note`) | which document series (proforma = PI) |
| `series` | text | e.g. financial year `2025-26`, or a branch code |
| `next_value` | bigint | incremented under a row lock (`SELECT … FOR UPDATE`) |
| `prefix` | text | e.g. `INV/2025-26/` |
| `updated_at` | timestamptz | |

Unique on `(org_id, kind, series)`. Allocation bumps `next_value` in the **same
transaction** that inserts the document, so numbers are unique and sequential even under
concurrency (see §9). Consider a Postgres sequence per series as an alternative if strict
gap-freeness isn't legally required.

### 4.2 `addresses` + `billing_profiles`

`billing_profiles` — the buyer's tax identity for an org (an org may have >1):

| column | type | notes |
|---|---|---|
| `id` | uuid pk | |
| `org_id` | uuid fk | |
| `legal_name` | text | as printed on the invoice |
| `gstin` | text null | 15-char; null = unregistered (B2C-style invoice) |
| `pan` | text null | |
| `email` / `phone` | text | invoice contact |
| `is_default` | bool | |
| `created_at` / `updated_at` | timestamptz | |

`addresses` — reusable billing/shipping addresses:

| column | type | notes |
|---|---|---|
| `id` | uuid pk | |
| `org_id` | uuid fk | |
| `type` | enum(`billing`,`shipping`) | |
| `line1` / `line2` / `city` / `state` / `state_code` / `postal_code` / `country` | text | `state_code` drives place-of-supply |
| `contact_name` / `contact_phone` | text null | shipping contact |
| `is_default` | bool | |
| `created_at` / `updated_at` | timestamptz | |

> Orders/invoices store an **immutable JSON snapshot** of the chosen billing profile +
> addresses, not just FKs, so editing an address later never rewrites an issued document.

### 4.3 `orders` — the commercial record / payable

| column | type | notes |
|---|---|---|
| `id` | uuid pk | |
| `org_id` | uuid fk | tenant scope |
| `project_id` | uuid fk null | link back to the project (nullable; hybrid-safe) |
| `order_number` | text unique | internal order ref, from `number_sequences` (`kind=order`) |
| `status` | enum | `draft, awaiting_payment, paid, partially_paid, fulfilled, cancelled, expired` |
| `currency` | char(3) default `INR` | |
| `subtotal_amount` | integer | Σ taxable line amounts (paise) |
| `tax_amount` | integer | Σ CGST+SGST+IGST |
| `total_amount` | integer | subtotal + tax − rounding |
| `amount_paid` | integer default 0 | Σ settled installments; drives partially_paid → paid |
| `rounding_amount` | integer | invoice rounding (may be ±) |
| `place_of_supply` | text | buyer state code — decides IGST vs CGST+SGST |
| `seller_gstin` | text | our GSTIN (from config) |
| `buyer_gstin` | text null | frozen from the billing profile |
| `billing_snapshot` | jsonb | frozen billing profile + address |
| `shipping_snapshot` | jsonb null | frozen shipping address |
| `notes` | jsonb | |
| `expires_at` | timestamptz null | unpaid orders expire → re-checkout |
| `created_by_membership_id` | uuid fk null | |
| `created_at` / `updated_at` | timestamptz | |

### 4.4 `order_items` — billable lines (the hybrid seam)

**A generic BILLING line, not a parts list.** It carries only the commercial/tax facts
every line needs; anything service-specific is delegated to `ref_id` (the service's own
detail table) and `metadata`. This is why it scales to any project type without new
columns per service — the same pattern Stripe/Shopify line items use.

| column | type | notes |
|---|---|---|
| `id` | uuid pk | |
| `order_id` | uuid fk | |
| `installment_id` | uuid fk null | the milestone this line is paid under (null = whole-order) |
| `line_type` | enum(`service`,`fee`,`shipping`,`discount`,`adjustment`) | not every line is a service |
| `service_type` | enum(`component_sourcing`,`pcb_fab`,`pcb_assembly`) null | set only on service lines |
| `ref_type` | text null | the service detail table `ref_id` points at (CS: `bom_quote_offer`; fab: `pcb_fab_specs`) |
| `ref_id` | uuid null | the service's own detail/spec row — where the real detail lives |
| `description` | text | printed on the PI and tax invoice |
| `tax_code` | text null | **HSN** (goods) or **SAC** (services — fab/assembly) |
| `tax_code_type` | enum(`hsn`,`sac`) null | which code system |
| `quantity` | integer | lump-sum job = 1 |
| `unit_amount` | integer | per-unit price (paise), **frozen at checkout**; negative for a discount |
| `taxable_amount` | integer | quantity × unit_amount |
| `tax_rate_bps` | integer | e.g. 1800 = 18% |
| `tax_amount` | integer | |
| `line_total` | integer | taxable + tax |
| `metadata` | jsonb | frozen per-service snapshot (see below) |
| `created_at` | timestamptz | |

**Why this scales to any project type**
- The shared table holds only generic commercial columns. **No per-service columns** ever
  get added — service specifics live in the service's detail table (`ref_id`) and in
  `metadata`. Fab/assembly are *services* → `tax_code_type = sac`; goods → `hsn`.
- `line_type` lets non-service lines coexist: **shipping, platform/handling fee, tooling
  /NRE, and discounts** (negative `unit_amount`) — none of which map to a `service_type`.
- A service emits **as many lines as it needs**: component sourcing → many (one per
  selected line); PCB fab/assembly → usually **one** (`ref` → `pcb_fab_specs` /
  `pcb_assembly_specs` holding dimensions, layers, gerbers, placements, …).

**What a component-sourcing checkout freezes (full traceability)** — the PI (proforma
invoice) and the tax invoice both render **purely from these frozen rows**, so they
reflect *exactly* what the user selected:
- **The exact subset** — 80 of 100 BOM lines → **80 `order_items`**; the 20 excluded are
  simply absent. The included set IS the record.
- **The chosen offer per line, frozen** — `ref` → the immutable `bom_quote_offer`, and
  `unit_amount` + `metadata` copy its price/supplier so the mutable `supplier_offers`
  cache can't drift what was billed.
- **`metadata` captures the CS-specific selection**: `{ selectionBasis:
  best_price|best_lead_time|custom, source: digikey|mouser|vendor, supplierPartNumber,
  leadTimeDays, moqFlags }`. **Vendor pricing is just `source = 'vendor'`** (a new value
  in the existing `offer_source` set), so a vendor-priced line is distinguishable from a
  distributor-priced one at the row level.
- ⚠ **Gap to close:** today only *manual* picks are persisted (`selected_offer_id`);
  best-price / best-lead-time / vendor-vs-distributor are **frontend-derived and not
  stored**. So the **checkout request must send, per selected line,
  `{ offerId, basis }`**, and the CS `CheckoutContributor` freezes each into an
  `order_item`. Without it, the order can't record which offer, which source, or on what
  basis.

### 4.5 `order_installments` — the payable portions (full = one 100% row)

| column | type | notes |
|---|---|---|
| `id` | uuid pk | |
| `order_id` | uuid fk | |
| `sequence` | integer | 1-based order within the schedule |
| `label` | text | e.g. `Advance 30%`, `Component sourcing`, `On dispatch` |
| `kind` | enum(`financial`,`milestone`) | pure split vs service-phase |
| `amount` | integer | paise; Σ across the order = `orders.total_amount` |
| `status` | enum | `pending, awaiting_payment, paid, cancelled` |
| `due_date` | date null | for scheduled advances |
| `settled_payment_id` | uuid fk null | the payment that paid it |
| `created_at` / `updated_at` | timestamptz | |

- For **milestone** installments, `order_items.installment_id` links each line to the
  installment that covers it, so settling one milestone fulfils only its items.
- Unique on `(order_id, sequence)`. A full-payment order has a single row (100%).

### 4.6 `payments` — provider-agnostic money movement

| column | type | notes |
|---|---|---|
| `id` | uuid pk | |
| `org_id` | uuid fk | |
| `order_id` | uuid fk | denormalized for scoping/reporting |
| `installment_id` | uuid fk | the portion this payment settles (the true payable) |
| `provider` | enum(`razorpay`) | the seam |
| `amount` | integer | paise (= the installment's amount) |
| `currency` | char(3) | |
| `status` | enum | `created, pending, authorized, captured, failed, cancelled, refunded, partially_refunded` |
| `provider_order_id` | text unique | Razorpay order id |
| `provider_payment_id` | text unique null | set on success |
| `idempotency_key` | text unique | dedupes checkout creation |
| `method` | text null | card/upi/netbanking (from webhook) |
| `error_code` / `error_description` | text null | on failure |
| `amount_refunded` | integer default 0 | running total |
| `notes` | jsonb | |
| `created_at` / `updated_at` | timestamptz | |

**Structural guard against double payment:** partial unique index —
> one **non-terminal** payment per `installment_id` `WHERE status IN ('created','pending','authorized')`.
> Different installments of the same order may each have a live payment; one installment
> can't be paid twice.

### 4.7 `payment_events` — webhook idempotency + audit (append-only)

`id, payment_id (fk null), provider, dedupe_key text UNIQUE, event_type,
signature_verified bool, raw_payload jsonb, received_at`

- `dedupe_key` = provider event id, or `hash(event_type + entity_id + status)` when no
  stable id is sent. **Unique** → a retried/duplicate webhook is a no-op insert.

### 4.8 `refunds`

`id, payment_id fk, order_id fk, provider_refund_id unique, amount, status enum
(created,processed,failed), reason, credit_note_id fk null, notes jsonb,
created_at, updated_at`

### 4.9 `invoices` — GST tax invoice (ONE per order, at supply / full payment)

> Default: **one tax invoice per order** (issued at supply / when fully paid), with a
> **receipt per payment part** (§4.12). Progressive per-installment invoicing is an
> allowed alternative some businesses use — a business decision, not a schema change.

| column | type | notes |
|---|---|---|
| `id` | uuid pk | |
| `org_id` | uuid fk | |
| `order_id` | uuid fk | |
| `payment_id` | uuid fk null | the payment that triggered it |
| `invoice_number` | text unique | from `number_sequences` (`kind=invoice`, per-FY series) |
| `type` | enum(`tax_invoice`,`proforma`) | |
| `status` | enum(`issued`,`cancelled`) | issued invoices are immutable |
| `invoice_date` | date | |
| `place_of_supply` | text | |
| `seller_gstin` / `buyer_gstin` | text | frozen |
| `billing_snapshot` / `shipping_snapshot` | jsonb | frozen |
| `subtotal_amount` | integer | |
| `cgst_amount` / `sgst_amount` / `igst_amount` | integer | one pair set, per place of supply |
| `rounding_amount` | integer | |
| `total_amount` | integer | |
| `document_key` | text null | S3 key of the invoice PDF |
| `created_at` | timestamptz | |

### 4.10 `invoice_items` — frozen tax lines

`id, invoice_id fk, description, tax_code, tax_code_type (hsn|sac), quantity, unit_amount,
taxable_amount, cgst_rate_bps/cgst_amount, sgst_rate_bps/sgst_amount,
igst_rate_bps/igst_amount, line_total` — copied from `order_items` at issue time so the
invoice is self-contained (goods carry an HSN code, services a SAC code).

### 4.11 `credit_notes` — refund tax document (design-ahead)

`id, org_id fk, invoice_id fk, refund_id fk null, credit_note_number unique, reason,
subtotal_amount, cgst/sgst/igst_amount, total_amount, document_key, created_at`

### 4.12 `receipts` — one per settled installment/payment

A receipt acknowledges money **received**. It's distinct from the invoice: an order has
**one PI and one tax invoice**, but **one receipt per payment part** (4 parts → 4
receipts). The receipt's *content* already lives in the `payment` row — so we persist a
lightweight record (mainly for a stable, auditable **number**) and render the PDF on
demand; we do **not** generate receipts frontend-only.

| column | type | notes |
|---|---|---|
| `id` | uuid pk | |
| `org_id` | uuid fk | |
| `payment_id` | uuid fk unique | the captured payment being acknowledged (1:1) |
| `order_id` / `installment_id` | uuid fk | denormalized for scoping/lookup |
| `receipt_number` | text unique | from `number_sequences` (`kind=receipt`) |
| `type` | enum(`payment_receipt`,`advance_receipt`) | advance = pre-supply (GST §7) |
| `amount` | integer | paise received |
| `method` | text null | card/upi/… (from the payment) |
| `received_at` | timestamptz | capture time |
| `document_key` | text null | S3 key of the rendered PDF (lazy) |
| `created_at` | timestamptz | |

Created idempotently when a payment reaches `captured` (guarded by the unique
`payment_id`), in the same transaction that marks the installment paid.

### 4.13 Enums to add (`constants.ts` + `enums.ts`)

`payment_provider`, `payment_status`, `order_status`, `installment_status`,
`installment_kind`, `line_type`, `service_type`, `tax_code_type`, `invoice_type`,
`invoice_status`, `receipt_type`, `refund_status`, `address_type`, `number_sequence_kind`.
(`source` on a CS line reuses the existing `offer_source` enum — add `vendor` to it when
vendor quoting lands.)

---

## 5. Razorpay flow (end to end)

```
1. POST …/projects/:id/checkout
     → compute amounts SERVER-SIDE from the frozen selected offers
     → create order(draft→awaiting_payment) + order_items + issue the PI (proforma
        invoice: number + PDF async)
     → create payment(created) + Razorpay Order (with Idempotency-Key)
     → return { razorpayOrderId, keyId, amount, currency, paymentId, orderId }
     (idempotent: an existing non-terminal payment for the order is REUSED)

2. Frontend opens Razorpay Checkout.

3. Success callback { razorpay_payment_id, order_id, signature }
     → POST …/payments/:id/verify → verify callback signature, OPTIMISTIC mark (UX only).

4. Razorpay → POST /webhooks/razorpay (public, RAW body, signature-gated) ← AUTHORITATIVE
     → insert payment_event (dedupe) → advance state machine
     → on `captured`: assert amount==installment.amount → mark payment captured +
        installment paid + bump order.amount_paid → create a RECEIPT for this payment
        (number + PDF async) → when the order becomes fully paid, issue the single
        INVOICE (number + items + PDF async) → dispatch FULFILMENT per settled item
        — ALL in one transaction + audit_log rows, all idempotent.

5. Reconciliation cron: for payments stuck in created/pending past N minutes,
   fetchPayment() from Razorpay and reconcile; expire orders past expires_at.
```

### 5.1 Checkout request payload (one endpoint, per-service payloads)

There is **one generic checkout endpoint**, not one per service. Because each service
needs a different payload, the body is an envelope carrying a **discriminated union of
per-service segments** — each service owns and validates its own slice; the shared core
just routes.

```jsonc
POST …/checkout
{
  "projectId": "…",
  "billingProfileId": "…", "shippingAddressId": "…",
  "installments": [ { "label": "Advance 40%", "amount": 472000 }, … ],  // optional; omitted = one 100% installment
  "segments": [
    { "serviceType": "component_sourcing",
      "payload": { "lines": [ { "bomQuoteLineId": "…", "offerId": "…" } ] } },   // offerId is the source of truth
    { "serviceType": "pcb_fab",
      "payload": { "specId": "…", "quantity": 10 } }
  ]
}
```

How it resolves:
1. **Envelope schema** (Zod) validates the shared fields + `segments[]`.
2. **`segments` is `z.discriminatedUnion('serviceType', […])`** — each service **registers
   its own variant schema** (CS: `{ lines:[{ bomQuoteLineId, offerId }] }`; fab:
   `{ specId, quantity, … }`), so each payload is validated by its own shape.
3. The checkout service iterates segments and calls
   `CHECKOUT[seg.serviceType].buildItems(seg.payload)` — payload already typed as that
   service's variant. Each contributor **recomputes prices server-side** (CS: from each
   `bom_quote_offer`, never the client amount) and returns frozen `order_items`.
4. All items merge into **one order** → one PI, payment(s), tax invoice. Hybrid falls out
   because segments can mix services.
5. Checkout is a **single atomic order**, so a bad segment rejects the whole request
   (400) — unlike the resilient batch endpoints, all-or-nothing is correct here.

Same total-registry / discriminated-union pattern as the projects feature: adding a
service = register its segment schema + `CheckoutContributor`; the envelope and the
payment/order/invoice core never change (and it won't compile until the new
`service_type`'s schema is registered).

A read-only **preview/quote** endpoint accepts the *same* payload and returns the computed
subtotal/tax/total for review — but the amount shown is never trusted; checkout
recomputes and freezes.

### 5.2 Table-filling flow (which rows are written, when)

Chronological lifecycle — `I` = INSERT, `U` = UPDATE. Each phase is one DB transaction
(document numbers allocated from `number_sequences` inside the same txn; PDFs rendered
async after commit, then the `*_document_key` is `U`-ed).

**Phase 0 — Setup (independent of checkout)**
- `I billing_profiles`, `I addresses` — the user maintains these once; reused across orders.

**Phase 1 — Checkout / order placement** (one txn; `POST …/checkout`)
- `U number_sequences` — allocate `order_number` (and the PI's `proforma` number).
- `I orders` — status `awaiting_payment`; frozen billing/shipping snapshots; amounts;
  `expires_at`.
- `I order_items` — one per segment/line; **prices frozen** (CS: from each
  `bom_quote_offer`; source/basis into `metadata`).
- `I order_installments` — 1 row (100%) or N rows; Σ amount == `orders.total_amount`.
- `I invoices(type=proforma)` + `I invoice_items` — the PI, numbered from the `proforma`
  series.
- `I audit_log`.
- *(after commit)* render the PI PDF → `U invoices.document_key`.

**Phase 2 — Pay an installment** (`POST …/checkout` reuse, or a pay-installment call)
- Reuse an existing non-terminal `payment` for the installment if present; else:
- call Razorpay `createOrder`, then `I payments` — status `created`, `installment_id`,
  `provider_order_id`, `idempotency_key`. Return `{ razorpayOrderId, keyId, paymentId }`.

**Phase 3 — Browser verify callback** (optimistic, UX only)
- `U payments` — e.g. → `authorized` (not authoritative; the webhook decides).

**Phase 4 — Webhook `payment.captured`** (authoritative; one txn, idempotent)
- `I payment_events` — unique `dedupe_key`; a duplicate webhook is a no-op here and stops.
- `U payments` — → `captured`, set `provider_payment_id`, `method`.
- `U order_installments` — the paid one → `paid`, `settled_payment_id`.
- `U orders` — `amount_paid += installment.amount`; status → `partially_paid` or `paid`.
- `U number_sequences` + `I receipts` — one receipt for this payment (async PDF → `U
  receipts.document_key`).
- **When the order becomes fully paid:** `U number_sequences` + `I invoices` + `I
  invoice_items` (copied from `order_items`); async PDF → `U invoices.document_key`.
- Dispatch `FULFILMENT[service_type]` per settled item — writes the **service's own**
  tables (e.g. mark component-sourcing lines ordered); idempotent.
- `I audit_log` for each transition.

**Phase 4b — Webhook `payment.failed` / user cancel**
- `I payment_events`; `U payments` → `failed`/`cancelled`. Installment stays
  `awaiting_payment`; a retry creates a **new** `payments` row (the old one is terminal).

**Phase 5 — Refund (later)**
- Razorpay `refund`, then `I refunds`; `U payments` — `amount_refunded +=`, status →
  `partially_refunded`/`refunded`; `U number_sequences` + `I credit_notes` (async PDF);
  `U orders`/`order_installments` as needed.

**Phase 6 — Reconciliation cron**
- Stuck `created/pending` payments → `fetchPayment()` → reconcile (`U payments`, then the
  Phase-4 writes if actually captured). Orders past `expires_at` → `U orders` → `expired`.

Worked concretely: a 4-part payment (§14) runs **Phase 2→4 four times** — four `payments`,
four `order_installments` → `paid`, four `receipts` — with `orders.amount_paid` climbing
each time and the single `I invoices` firing only on the 4th (fully-paid) capture.

---

## 6. State machines (forward-only; stale transitions ignored)

**Order:** `draft → awaiting_payment → (paid | partially_paid) → fulfilled`; or
`awaiting_payment → expired/cancelled`.
**Payment:** `created → pending → authorized → captured → (partially_refunded | refunded)`;
or `→ failed | cancelled`.
**Invoice:** `issued → cancelled` (issued is otherwise immutable; corrections = credit
note + new invoice).

---

## 7. GST / tax handling

- **Place of supply** = buyer's `state_code`. If `buyer_state == seller_state` →
  **CGST + SGST** (rate split in half each); else → **IGST** (full rate). Store the
  resolved split on the invoice.
- **Rate** derived from the line's `tax_code`: **HSN** for goods (ties into the HSN
  classifier already built — a `hsn → gst_rate` map, or reuse `hsn_import_rules` if it
  carries GST) and **SAC** for services (fab/assembly — a small `sac → gst_rate` map).
- **Rounding**: compute per line in paise, sum, then round the invoice total to the rupee;
  store the delta in `rounding_amount`.
- **Unregistered buyer** (no GSTIN) → still a valid invoice; B2C rules, no input credit.
- **International / USD** (future) → no GST; a different invoice template. `currency` gates
  the tax logic.
- **TDS/TCS**, e-invoicing (IRN/QR for turnover over the threshold), e-way bills — noted as
  future compliance, out of scope for v1.

---

## 8. Document generation (PI, tax-invoice, credit-note PDFs)

- Rendered to PDF and stored in **S3** (reuse the uploads/S3 plumbing); the DB stores only
  the object key.
- **Generated asynchronously and idempotently** — never block payment capture on PDF
  rendering. A failed render is retried; the number is already reserved so re-render is
  stable.
- Numbers are allocated from `number_sequences` at document creation, **inside the
  transaction** that creates the row.

---

## 9. Numbering & concurrency (critical)

- Two invoices must never share a number. Allocate via `UPDATE number_sequences SET
  next_value = next_value + 1 … RETURNING next_value` (row-level lock) **in the same
  transaction** as the invoice insert, so a rollback frees nothing incorrectly and
  concurrent issuers serialise.
- GST invoice numbers reset per **financial year** (series = FY), with a prefix.
- Order, **proforma (PI)**, tax-invoice, **receipt**, and credit-note numbers are each
  their own series (independent counters in `number_sequences`).

---

## 10. Edge cases

### Concurrency / double-submit
- **Double-click / double-submit on Pay** → reuse the existing non-terminal payment
  (idempotency key + the partial-unique index); never create a second Razorpay order.
- **Two concurrent checkout calls** for one order → `SELECT … FOR UPDATE` on the order;
  loser reuses the winner's payment.
- **Duplicate webhooks** (Razorpay at-least-once, retries ~24h) → `payment_events.dedupe_key`
  unique → processed once.
- **Out-of-order webhooks** (`captured` before `order.paid`; late `failed` after
  `captured`) → forward-only state machine ignores stale/backward transitions.
- **verify + webhook both confirm** → converge idempotently; invoice + fulfilment guarded
  by order status so they fire once.
- **Invoice-number race** → row-locked sequence allocation (§9).

### Security
- **Signature verification** on the browser callback `HMAC(order|payment, key_secret)` AND
  the webhook `HMAC(rawBody, webhook_secret)`. Webhook route needs the **RAW body**.
- **Amount / currency tampering** — never trust client amount; compute from the frozen
  order; on capture assert Razorpay amount == order.total_amount.
- **Replay** — event dedupe + signature.
- **Tenant isolation** — checkout/verify/get scoped to the caller's org; webhook derives
  org from the payment record.
- Public webhook → rate-limit, fail closed on bad signature.

### Money / correctness
- **Crash after charge, before record** → webhook + reconciliation cron recover.
- **User closes tab after paying** → webhook still confirms.
- **Payment failed / cancelled** → mark failed; a fresh retry is allowed (order stays
  awaiting_payment until expiry).
- **Authorized-not-captured** → decide auto-capture (recommended `payment_capture=1`).
- **Order expired** (`expires_at`) → reject payment; re-checkout mints a new Razorpay
  order at the current amount.
- **Amount changed after the PI is generated** (offers re-sourced) → the order is frozen; changes
  require **cancel + new order** (versioning), never mutating a placed order.
- **Fulfilment idempotency** — mark-paid + downstream trigger is a no-op if already done.
- **Partial fulfilment** (some BOM lines unsourceable after payment) → refund that portion
  via a credit note; other items proceed. Order → `partially_paid`/adjusted.
- **Hybrid: one service fails to fulfil after a combined payment** → partial refund +
  credit note for that item only; others fulfil.
- **Amount ≤ 0**, empty order, order with zero items → reject at checkout.
- **Currency**: INR only for GST; integer paise throughout; explicit rounding.

### Installments / step-by-step
- **Installments must sum to the order total** — validated at order creation; a rounding
  remainder is absorbed into the last installment.
- **Double-pay one installment** → per-installment partial-unique index (not per-order).
- **Out-of-order payment** (pay milestone 2 before 1) → allowed or blocked by the
  schedule's `sequence` rule; advances are usually ordered, milestones may be independent.
- **`amount_paid` accounting** must be exact — only a `captured` (not merely authorized)
  installment increments it; a later refund decrements it and can move `paid → partially_paid`.
- **Order total changes while a schedule is live** → only *unpaid* installments may be
  rescheduled; paid ones are frozen (already invoiced). A material change = cancel + new order.
- **Per-installment fulfilment** — settling a milestone fulfils only its linked
  `order_items`; the rest stay awaiting their installment. Idempotent per installment.
- **Advance-payment GST** — an advance received before supply may need an *advance receipt*
  voucher, with the tax invoice on actual supply (see §7); each installment still gets its
  own document.
- **Abandoned schedule** — order paid partway then never completed → expiry/cancellation
  policy for the remaining installments (refund the paid milestones? keep as credit?).

### Documents / GST
- **Invoice numbering gaps / duplicates** → row-locked sequence.
- **Place-of-supply resolution** (IGST vs CGST+SGST) from buyer vs seller state.
- **Missing buyer GSTIN** → B2C-style invoice, no input credit.
- **Address/GSTIN changed after issue** → issued invoice uses the frozen snapshot;
  corrections are a credit note + fresh invoice, never an edit.
- **PDF render failure** → async retry; number already reserved (stable).
- **Refund → credit note** with reversed GST; `amount_refunded` tracked on the payment.

### Operational
- **Idempotency-Key** to Razorpay on order-create so an API retry doesn't double-create.
- **Timeouts / network errors** to Razorpay → retry with the idempotency key.
- **Webhook** persists-then-2xx fast (retries on non-2xx); heavy work deferred but
  idempotent.
- **Reconciliation cron** for stuck payments + order expiry sweep.
- **Test vs live** keys; `audit_log` on every state transition.

---

## 11. Config / secrets (`env.ts` + `.env.example`)

```
RAZORPAY_KEY_ID
RAZORPAY_KEY_SECRET
RAZORPAY_WEBHOOK_SECRET
SELLER_GSTIN            # printed on invoices
SELLER_STATE_CODE       # place-of-supply base for CGST/SGST vs IGST
```
Feature optional: checkout 503s when unconfigured (Tavily pattern).

---

## 12. Implementation steps (phased)

1. **Schema + migrations + enums + env** — `number_sequences`, `billing_profiles`,
   `addresses`, `orders`, `order_items`, `order_installments`, `payments`,
   `payment_events`, `refunds`, `invoices`, `invoice_items`, `receipts`, `credit_notes`
   (+ the per-installment partial-unique index).
2. **Provider seam** — `PaymentProvider` + `RazorpayProvider`.
3. **Commercial core** — orders/order_items repo + service; the `CheckoutContributor`
   registry + `createCsCheckoutContributor` (amounts from selected offers).
4. **Payment core** — repo + service (`createCheckout`, `verify`, `handleWebhook`,
   `reconcile`), idempotent/transactional/audited; the raw-body webhook route.
5. **Fulfilment registry** — `FulfilmentHandler` + `createCsFulfilmentHandler`.
6. **Numbering + PI (proforma) PDF** (pre-payment), then **tax invoice + PDF** (post-payment).
7. **Reconciliation + expiry crons**; tests for state machine, signature verify,
   number allocation, GST split.
8. **Refunds + credit notes** — **in v1** (decided): `refunds`/`credit_notes` writes,
   Razorpay refund call, GST reversal, credit-note number + PDF.

---

## 13. Decisions & still-open questions

**Decided**
- **3 — Payments can be full OR in parts, but the documents are single.** An order supports
  a full payment or an installment split (§2.5), yet has **exactly one PI and one tax
  invoice** regardless of how many parts it's paid in (one receipt per part).
- **8 — The user chooses the split at checkout** (e.g. 30/70, 40/60, or 100%). The
  checkout payload's `installments` array is user-supplied; there are no fixed platform
  templates. `100%` is just the single-installment case.
- **7 — Refunds + credit notes are IN v1** (not deferred). Phase 8 is part of the initial
  build.
- **5 — The pre-payment document is the platform-issued PI** (`invoices.type = proforma`),
  issued **at checkout**. (A PO is the customer's own doc — see #6.)

**Ask/resolve during the build (not blocking the schema)**
1. **The exact component-sourcing amount** — Σ selected offers (unit × adjusted qty), plus
   any platform/sourcing fee/margin and shipping. Settle when wiring the CS contributor.
2. **GST rate per HSN/SAC source** — reuse `hsn_import_rules` if it carries a rate, else a
   small `code → gst_rate` map. Settle when wiring tax computation.

**Still open**
4. **Auto-capture vs authorize-then-capture** (recommend auto-capture, `payment_capture=1`).
6. **Customer-uploaded PO** — *deferred / leave for now.* Not in v1. If added later, a
   nullable `orders.customer_po_document_key` (+ their PO number) as a pure attachment.

---

## 14. Worked example — component sourcing (full payment vs 4 parts)

All amounts are **paise** (₹ in parentheses). Buyer and seller are both in Karnataka
(place of supply `29`) → intra-state → **CGST + SGST**. Every column of every table is
shown. Single-row tables are `field | value`; multi-row tables are transposed
(`column | row1 | row2 …`) so all columns fit. Same order/lines in both scenarios; only
the installments / payments / receipts differ.

### Shared rows (identical in both scenarios)

**`orders`** (one row — all columns)
| column | value |
|---|---|
| id | ord_1 |
| org_id | org_1 |
| project_id | proj_1 |
| order_number | ORD/2025-26/0007 |
| status | *(per scenario — see below; final `fulfilled`)* |
| currency | INR |
| subtotal_amount | 1000000 (₹10,000) |
| tax_amount | 180000 (₹1,800) |
| total_amount | 1180000 (₹11,800) |
| amount_paid | *(per scenario — see below; final 1180000)* |
| rounding_amount | 0 |
| place_of_supply | 29 (Karnataka) |
| seller_gstin | 29AABCE1234F1Z5 |
| buyer_gstin | 29AAGCB5678H1Z2 |
| billing_snapshot | `{legal_name:"Acme Electronics Pvt Ltd", gstin:"29AAGCB5678H1Z2", line1:"12 MG Road", city:"Bengaluru", state_code:"29", pin:"560001"}` |
| shipping_snapshot | `{contact:"Store", line1:"Plot 7, Peenya", city:"Bengaluru", state_code:"29", pin:"560058"}` |
| notes | `{}` |
| expires_at | 2026-08-13T18:30:00Z |
| created_by_membership_id | mem_1 |
| created_at | 2026-08-06T10:00:00Z |
| updated_at | 2026-08-06T10:15:00Z |

**`order_items`** (two rows — all columns, transposed)
| column | oi_1 | oi_2 |
|---|---|---|
| id | oi_1 | oi_2 |
| order_id | ord_1 | ord_1 |
| installment_id | null | null |
| line_type | service | service |
| service_type | component_sourcing | component_sourcing |
| ref_type | bom_quote_offer | bom_quote_offer |
| ref_id | bqo_1 | bqo_2 |
| description | MOSFET P-CH 30V 3.7A SOT23 | CAP CER 100nF 50V X7R 0402 |
| tax_code | 85423900 | 85322400 |
| tax_code_type | hsn | hsn |
| quantity | 100 | 100 |
| unit_amount | 8000 (₹80) | 2000 (₹20) |
| taxable_amount | 800000 | 200000 |
| tax_rate_bps | 1800 | 1800 |
| tax_amount | 144000 | 36000 |
| line_total | 944000 | 236000 |
| metadata | `{selectionBasis:"best_price", source:"digikey", supplierPartNumber:"497-1234-1-ND", leadTimeDays:21}` | `{selectionBasis:"best_lead_time", source:"mouser", supplierPartNumber:"81-GRM155R71H104K", leadTimeDays:14}` |
| created_at | 2026-08-06T10:00:00Z | 2026-08-06T10:00:00Z |

> **PI (proforma invoice) — issued at checkout, before payment.** It's an `invoices` row
> with `type = proforma`, `status = issued`, `invoice_number` from the *proforma* series
> (e.g. `PI/2025-26/0005`), `payment_id = null`, and its own `invoice_items` — otherwise
> the **same columns and amounts** as the tax invoice below. So each order has two
> `invoices` rows: the PI (at placement) and the tax invoice (below, on full payment).

**`invoices`** — the **tax invoice** (ONE row — issued when fully paid; all columns)
| column | value |
|---|---|
| id | inv_1 |
| org_id | org_1 |
| order_id | ord_1 |
| payment_id | pay_1 (A) / pay_4 (B) — the completing payment |
| invoice_number | INV/2025-26/0009 |
| type | tax_invoice |
| status | issued |
| invoice_date | 2026-08-06 |
| place_of_supply | 29 |
| seller_gstin | 29AABCE1234F1Z5 |
| buyer_gstin | 29AAGCB5678H1Z2 |
| billing_snapshot | *(same as order)* |
| shipping_snapshot | *(same as order)* |
| subtotal_amount | 1000000 |
| cgst_amount | 90000 (₹900) |
| sgst_amount | 90000 (₹900) |
| igst_amount | 0 |
| rounding_amount | 0 |
| total_amount | 1180000 |
| document_key | s3://elecbits/inv/inv_1.pdf |
| created_at | 2026-08-06T10:20:00Z |

**`invoice_items`** (two rows — all columns, transposed; frozen from order_items)
| column | ii_1 | ii_2 |
|---|---|---|
| id | ii_1 | ii_2 |
| invoice_id | inv_1 | inv_1 |
| description | MOSFET P-CH 30V 3.7A SOT23 | CAP CER 100nF 50V X7R 0402 |
| tax_code | 85423900 | 85322400 |
| tax_code_type | hsn | hsn |
| quantity | 100 | 100 |
| unit_amount | 8000 | 2000 |
| taxable_amount | 800000 | 200000 |
| cgst_rate_bps | 900 | 900 |
| cgst_amount | 72000 | 18000 |
| sgst_rate_bps | 900 | 900 |
| sgst_amount | 72000 | 18000 |
| igst_rate_bps | 0 | 0 |
| igst_amount | 0 | 0 |
| line_total | 944000 | 236000 |

---

### Scenario A — paid fully, one time

`orders`: `amount_paid` = 1180000, `status` walks `awaiting_payment → paid → fulfilled`.

**`order_installments`** (one 100% row — all columns)
| column | value |
|---|---|
| id | inst_1 |
| order_id | ord_1 |
| sequence | 1 |
| label | Full payment |
| kind | financial |
| amount | 1180000 |
| status | paid |
| due_date | null |
| settled_payment_id | pay_1 |
| created_at | 2026-08-06T10:00:00Z |
| updated_at | 2026-08-06T10:15:00Z |

**`payments`** (one row — all columns)
| column | value |
|---|---|
| id | pay_1 |
| org_id | org_1 |
| order_id | ord_1 |
| installment_id | inst_1 |
| provider | razorpay |
| amount | 1180000 |
| currency | INR |
| status | captured |
| provider_order_id | order_RZP_aaa |
| provider_payment_id | pay_RZP_aaa |
| idempotency_key | chk:ord_1:inst_1 |
| method | upi |
| error_code | null |
| error_description | null |
| amount_refunded | 0 |
| notes | `{}` |
| created_at | 2026-08-06T10:12:00Z |
| updated_at | 2026-08-06T10:15:00Z |

**`payment_events`** (the authoritative capture event — all columns)
| column | value |
|---|---|
| id | pe_1 |
| payment_id | pay_1 |
| provider | razorpay |
| dedupe_key | evt_rzp_aaa_captured |
| event_type | payment.captured |
| signature_verified | true |
| raw_payload | `{ event:"payment.captured", payload:{ payment:{ entity:{ id:"pay_RZP_aaa", amount:1180000, status:"captured", method:"upi" }}}}` |
| received_at | 2026-08-06T10:15:00Z |

**`receipts`** (one row — all columns)
| column | value |
|---|---|
| id | rcp_1 |
| org_id | org_1 |
| payment_id | pay_1 |
| order_id | ord_1 |
| installment_id | inst_1 |
| receipt_number | RCP/2025-26/0011 |
| type | payment_receipt |
| amount | 1180000 |
| method | upi |
| received_at | 2026-08-06T10:15:00Z |
| document_key | s3://elecbits/rcp/rcp_1.pdf |
| created_at | 2026-08-06T10:15:00Z |

→ 1 order, **1 PI**, **1 tax invoice**, **1 receipt**, 1 payment, 1 installment.

---

### Scenario B — paid in 4 equal parts (₹2,950 each)

`orders`: `amount_paid` climbs 295000 → 590000 → 885000 → 1180000; `status` walks
`awaiting_payment → partially_paid → partially_paid → partially_paid → paid → fulfilled`.
(All other `orders` / `order_items` / `invoice(_items)` columns are exactly as the Shared
rows above.)

**`order_installments`** (four rows — all columns, transposed)
| column | inst_1 | inst_2 | inst_3 | inst_4 |
|---|---|---|---|---|
| id | inst_1 | inst_2 | inst_3 | inst_4 |
| order_id | ord_1 | ord_1 | ord_1 | ord_1 |
| sequence | 1 | 2 | 3 | 4 |
| label | Part 1 of 4 | Part 2 of 4 | Part 3 of 4 | Part 4 of 4 |
| kind | financial | financial | financial | financial |
| amount | 295000 | 295000 | 295000 | 295000 |
| status | paid | paid | paid | paid |
| due_date | null | null | null | null |
| settled_payment_id | pay_1 | pay_2 | pay_3 | pay_4 |
| created_at | 10:00:00Z | 10:00:00Z | 10:00:00Z | 10:00:00Z |
| updated_at | 10:15Z | 11:40Z | 14:05Z | 16:20Z |

**`payments`** (four rows — all columns, transposed)
| column | pay_1 | pay_2 | pay_3 | pay_4 |
|---|---|---|---|---|
| id | pay_1 | pay_2 | pay_3 | pay_4 |
| org_id | org_1 | org_1 | org_1 | org_1 |
| order_id | ord_1 | ord_1 | ord_1 | ord_1 |
| installment_id | inst_1 | inst_2 | inst_3 | inst_4 |
| provider | razorpay | razorpay | razorpay | razorpay |
| amount | 295000 | 295000 | 295000 | 295000 |
| currency | INR | INR | INR | INR |
| status | captured | captured | captured | captured |
| provider_order_id | order_RZP_p1 | order_RZP_p2 | order_RZP_p3 | order_RZP_p4 |
| provider_payment_id | pay_RZP_p1 | pay_RZP_p2 | pay_RZP_p3 | pay_RZP_p4 |
| idempotency_key | chk:ord_1:inst_1 | chk:ord_1:inst_2 | chk:ord_1:inst_3 | chk:ord_1:inst_4 |
| method | upi | card | upi | netbanking |
| error_code | null | null | null | null |
| error_description | null | null | null | null |
| amount_refunded | 0 | 0 | 0 | 0 |
| notes | `{}` | `{}` | `{}` | `{}` |
| created_at | 10:12Z | 11:38Z | 14:02Z | 16:18Z |
| updated_at | 10:15Z | 11:40Z | 14:05Z | 16:20Z |

**`receipts`** (four rows — all columns, transposed)
| column | rcp_1 | rcp_2 | rcp_3 | rcp_4 |
|---|---|---|---|---|
| id | rcp_1 | rcp_2 | rcp_3 | rcp_4 |
| org_id | org_1 | org_1 | org_1 | org_1 |
| payment_id | pay_1 | pay_2 | pay_3 | pay_4 |
| order_id | ord_1 | ord_1 | ord_1 | ord_1 |
| installment_id | inst_1 | inst_2 | inst_3 | inst_4 |
| receipt_number | RCP/2025-26/0011 | RCP/2025-26/0012 | RCP/2025-26/0013 | RCP/2025-26/0014 |
| type | payment_receipt | payment_receipt | payment_receipt | payment_receipt |
| amount | 295000 | 295000 | 295000 | 295000 |
| method | upi | card | upi | netbanking |
| received_at | 10:15Z | 11:40Z | 14:05Z | 16:20Z |
| document_key | s3://…/rcp_1.pdf | s3://…/rcp_2.pdf | s3://…/rcp_3.pdf | s3://…/rcp_4.pdf |
| created_at | 10:15Z | 11:40Z | 14:05Z | 16:20Z |

(There are also **four `payment_events`** rows — one `payment.captured` per payment, each
with a distinct `dedupe_key` — omitted here for brevity; identical shape to Scenario A's.)

→ 1 order, **1 PI**, **1 tax invoice** (issued when the 4th part captures and the order is fully
paid), **4 receipts**, 4 payments, 4 installments.

> If the 4 parts were **service-phase milestones** instead of a financial split, each
> installment would carry `kind = milestone` and the relevant `order_items` would point
> at it via `installment_id`, so settling a milestone fulfils only its items. Here (a
> single-service financial split over the same items) fulfilment follows the order's
> business rule — e.g. on full payment.
