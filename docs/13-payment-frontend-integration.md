# Payment API — Frontend Integration Guide

How to take a payment for **component sourcing** from the browser, end to end. It covers the
one-time setup (billing profile + address), the checkout call, opening Razorpay Checkout,
verifying the result, and polling for the final status.

> **Money is always in integer minor units.** Every `amount` in these APIs is **paise**
> (₹1 = `100`). Currency is `INR`. Pass amounts through to Razorpay unchanged.

---

## 0. Conventions

- **Base URL:** `/api/v1`
- **Everything is org-scoped:** paths are under `/api/v1/orgs/{orgId}/…`.
- **Auth:** every request needs the user's access token:
  `Authorization: Bearer <accessToken>`.
- **Content type:** `application/json` for all bodies.
- **Errors** use a shared envelope:
  ```json
  { "error": { "message": "Billing profile not found", "code": "..." }, "requestId": "…" }
  ```

The webhook (Razorpay → our server) is **not** your concern — it's the backend's source of
truth and settles the order automatically. Your job is: checkout → open Razorpay → verify →
show status.

---

## 1. The flow at a glance

```mermaid
sequenceDiagram
    participant FE as Frontend
    participant API as Our API
    participant RZP as Razorpay

    Note over FE,API: one-time: create a billing profile (+ address)
    FE->>API: POST /payments/checkout
    API-->>FE: { orderId, paymentId, providerOrderId, keyId, amount, currency }
    FE->>RZP: open Checkout (keyId, providerOrderId, amount)
    RZP-->>FE: success -> { razorpay_order_id, razorpay_payment_id, razorpay_signature }
    FE->>API: POST /payments/verify (those 3 fields)
    API-->>FE: { status: "captured" | "authorized" | … }
    RZP-->>API: webhook payment.captured (authoritative, async)
    FE->>API: GET /payments/{paymentId}  (poll until captured)
```

---

## 2. One-time setup — billing profile (required) + address (optional)

Checkout **requires** a `billingProfileId`. Create one once per org (reuse it after that).

### Create a billing profile

`POST /api/v1/orgs/{orgId}/billing-profiles`

```json
{
  "legalName": "Azoox Technologies Pvt Ltd",
  "tradeName": "Azoox",
  "taxId": "29AABCE1234F1Z5",
  "taxIdType": "gstin",
  "line1": "No 1, MG Road",
  "city": "Bengaluru",
  "state": "Karnataka",
  "stateCode": "29",
  "postalCode": "560001",
  "country": "IN",
  "email": "billing@azoox.com",
  "phone": "+919000000000"
}
```

`201` →

```json
{
  "id": "b1a7…",
  "legalName": "Azoox Technologies Pvt Ltd",
  "taxId": "29AABCE1234F1Z5",
  "isDefault": false,
  "createdAt": "2026-08-08T10:00:00.000Z",
  "…": "…"
}
```

Only `legalName` is required; every other field is optional. Keep the returned `id` — that's
the `billingProfileId` for checkout.

- **List:** `GET /billing-profiles` → array (to let the user pick one).
- **Get / Update / Delete:** `GET|PATCH|DELETE /billing-profiles/{id}`.
- **Make it the default:** `PATCH /billing-profiles/{id}` with `{ "isDefault": true }`
  (default is *promoted*, never set at create time).

### Create a shipping address (optional)

`POST /api/v1/orgs/{orgId}/addresses`

```json
{
  "label": "Warehouse 1",
  "line1": "Plot 42, Industrial Area",
  "city": "Bengaluru",
  "stateCode": "29",
  "postalCode": "560099",
  "country": "IN",
  "contactName": "Ops",
  "contactPhone": "+919000000001"
}
```

Only `line1` is required. Same CRUD shape as billing profiles (`GET|PATCH|DELETE
/addresses/{id}`, `GET /addresses` to list). Keep the `id` if you want to pass a
`shippingAddressId` to checkout.

---

## 3. Gather what to buy (component sourcing)

The checkout `segments` payload for component sourcing is a list of **`{ bomQuoteLineId,
offerId }` pairs** — one per BOM line the user is buying, with the offer they chose.

You already have these from the quotations screen:

`GET /api/v1/orgs/{orgId}/component-sourcing/bom-files/{bomFileId}/quotations`

returns each line (`bomQuoteLineId`) with its per-distributor offers (`offerId`). Whatever the
user selects becomes the `lines` array below. Only **priced** offers are payable — an
out-of-stock / no-price offer is rejected at checkout (409).

> You send **only the ids** — quantity and price are frozen server-side from the stored
> offer (and converted from the offer's currency, e.g. USD, into INR). The client can't
> influence what it's billed.

---

## 4. Checkout

`POST /api/v1/orgs/{orgId}/payments/checkout`

```json
{
  "billingProfileId": "b1a7…",
  "shippingAddressId": "a9c2…",
  "idempotencyKey": "a-stable-uuid-you-generate",
  "segments": [
    {
      "serviceType": "component_sourcing",
      "payload": {
        "lines": [
          { "bomQuoteLineId": "line-uuid-1", "offerId": "offer-uuid-1" },
          { "bomQuoteLineId": "line-uuid-2", "offerId": "offer-uuid-2" }
        ]
      }
    }
  ]
}
```

| Field                | Required | Notes                                                                    |
| -------------------- | -------- | ------------------------------------------------------------------------ |
| `billingProfileId`   | ✅       | From step 2.                                                             |
| `segments`           | ✅       | ≥1. For now only `serviceType: "component_sourcing"`.                    |
| `shippingAddressId`  | ❌       | Physical goods — recommended.                                            |
| `idempotencyKey`     | ❌       | **Strongly recommended.** A stable id you reuse if you retry the *same* checkout — prevents a double-submit creating two orders. Reuse it across retries; use a fresh one for a genuinely new checkout. |
| `installments`       | ❌       | Pay-in-parts split, e.g. `[{ "label": "Advance", "amount": 30000 }, { "amount": 70000 }]`. Amounts in **paise**, must **sum to the order total**, max 12. Omit for a single full payment. **Note:** only the *first* installment is payable today. |
| `projectId`          | ❌       | Link the order to a CS project.                                          |

`201` →

```json
{
  "orderId": "ord_…",
  "paymentId": "pay_…",
  "provider": "razorpay",
  "providerOrderId": "order_ABC123",
  "keyId": "rzp_test_XXXX",
  "amount": 100000,
  "currency": "INR"
}
```

- `providerOrderId` → Razorpay `order_id`
- `keyId` → Razorpay `key` (public key id)
- `amount` → what to charge **now** (the first installment; the full total if not split)
- `paymentId` → keep it; you'll poll `GET /payments/{paymentId}` later

---

## 5. Open Razorpay Checkout

Load the script once: `<script src="https://checkout.razorpay.com/v1/checkout.js"></script>`.

```ts
function openRazorpay(checkout, user) {
  const rzp = new Razorpay({
    key: checkout.keyId,
    order_id: checkout.providerOrderId,
    amount: checkout.amount, // paise, already correct
    currency: checkout.currency, // "INR"
    name: 'XOR for Enterprise',
    description: 'Component sourcing order',
    prefill: { email: user.email, contact: user.phone },
    handler: async (res) => {
      // res = { razorpay_order_id, razorpay_payment_id, razorpay_signature }
      await verifyPayment(checkout, res);
    },
    modal: {
      ondismiss: () => {
        /* user closed without paying — order stays awaiting_payment, expires later */
      },
    },
  });
  rzp.on('payment.failed', (e) => console.warn('payment failed', e.error));
  rzp.open();
}
```

---

## 6. Verify

On the Razorpay `handler` success, send the three returned fields to verify. This confirms
the signature server-side and reflects the payment immediately (it doesn't just trust the
browser).

`POST /api/v1/orgs/{orgId}/payments/verify`

```json
{
  "providerOrderId": "order_ABC123", // = razorpay_order_id
  "providerPaymentId": "pay_XYZ789", // = razorpay_payment_id
  "signature": "generated_signature" // = razorpay_signature
}
```

`200` → the payment's current status:

```json
{
  "id": "pay_…",
  "orderId": "ord_…",
  "installmentId": "inst_…",
  "provider": "razorpay",
  "status": "captured",
  "amount": 100000,
  "currency": "INR",
  "providerOrderId": "order_ABC123",
  "providerPaymentId": "pay_XYZ789",
  "method": "upi"
}
```

If the signature is invalid you get `400 PAYMENT_BAD_SIGNATURE`.

---

## 7. Poll for the final status

Verify usually returns `captured` already, but the **webhook is authoritative** and may land
a moment later. Poll until terminal:

`GET /api/v1/orgs/{orgId}/payments/{paymentId}` → same `PaymentStatus` shape.

**Statuses:** `created` → `pending` → `authorized` → **`captured`** (success). Terminal
failures: `failed`, `cancelled`, `refunded`, `partially_refunded`. Treat **`captured`** as
"paid". Poll a few times (e.g. every 2s for ~20s); if still not `captured`, the webhook will
settle it shortly regardless.

---

## 8. End-to-end (TypeScript)

```ts
const base = `/api/v1/orgs/${orgId}`;
const authed = (extra: RequestInit = {}) => ({
  ...extra,
  headers: {
    'content-type': 'application/json',
    authorization: `Bearer ${accessToken}`,
    ...(extra.headers || {}),
  },
});

async function payForOffers(lines: { bomQuoteLineId: string; offerId: string }[]) {
  // 1. checkout
  const checkout = await fetch(
    `${base}/payments/checkout`,
    authed({
      method: 'POST',
      body: JSON.stringify({
        billingProfileId,
        shippingAddressId, // optional
        idempotencyKey: crypto.randomUUID(),
        segments: [{ serviceType: 'component_sourcing', payload: { lines } }],
      }),
    }),
  ).then((r) => r.json());

  // 2. open Razorpay; on success -> verify
  openRazorpay(checkout, user);
}

async function verifyPayment(checkout, res) {
  await fetch(
    `${base}/payments/verify`,
    authed({
      method: 'POST',
      body: JSON.stringify({
        providerOrderId: res.razorpay_order_id,
        providerPaymentId: res.razorpay_payment_id,
        signature: res.razorpay_signature,
      }),
    }),
  );
  await pollUntilCaptured(checkout.paymentId);
}

async function pollUntilCaptured(paymentId: string) {
  for (let i = 0; i < 10; i++) {
    const p = await fetch(`${base}/payments/${paymentId}`, authed()).then((r) => r.json());
    if (p.status === 'captured') return p; // paid
    if (['failed', 'cancelled'].includes(p.status)) throw new Error(`payment ${p.status}`);
    await new Promise((r) => setTimeout(r, 2000));
  }
  // not captured yet — webhook will settle; show "processing"
}
```

---

## 9. Error reference (checkout / verify)

| Status | `code`                          | Meaning / what to show                                            |
| ------ | ------------------------------- | ----------------------------------------------------------------- |
| 400    | `CHECKOUT_EMPTY`                | No billable items in the cart.                                    |
| 400    | `CHECKOUT_BAD_TOTAL`            | Total isn't a positive integer.                                   |
| 400    | `CHECKOUT_AMOUNT_TOO_SMALL`     | An installment is below the ₹1 minimum.                           |
| 400    | `CHECKOUT_INSTALLMENTS_MISMATCH`| Installment amounts don't sum to the total.                      |
| 400    | (validation)                    | Bad body / duplicate line or offer / unknown field.               |
| 400    | `PAYMENT_BAD_SIGNATURE`         | (verify) Signature didn't match — do not treat as paid.           |
| 403    | —                               | Not a member of the org.                                          |
| 404    | —                               | Billing profile / shipping address / offer not found.             |
| 409    | `CHECKOUT_OFFER_NOT_SELECTABLE` | A chosen offer isn't priced (out of stock / no price).            |
| 422    | `FX_RATE_MISSING`               | Offer priced in a currency we can't convert yet — can't bill it.  |
| 503    | `PAYMENTS_UNAVAILABLE`          | Payments not configured on the server.                            |

---

## 10. Gotchas

- **Amounts are paise**, everywhere — never send rupees.
- **Reuse the same `idempotencyKey`** when retrying the *same* checkout (network retry,
  double click). A new key = a new order.
- **Don't treat verify's response as final on its own** — poll `GET /payments/{id}`; the
  webhook is the source of truth and will settle even if the browser never returns.
- **Split installments:** you can create the schedule, but only the first part is payable
  today — a "pay next installment" flow is not built yet.
- **Order expiry:** an unpaid order expires (a background sweep marks it `expired`); just
  start a fresh checkout.
```
