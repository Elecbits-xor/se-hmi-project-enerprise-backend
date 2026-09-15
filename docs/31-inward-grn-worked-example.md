# 31 — Inward and GRN: one delivery, traced through every table

A worked example of the receiving schema (`src/db/schema/inward.ts`, `src/db/schema/grn.ts`)
using a single realistic delivery. The same physical delivery is run twice:

- **Case A** — the vendor is registered on the platform and dispatched through it, so most
  rows are written by the system.
- **Case B** — the vendor is a local shop that is not on the platform at all, so every row
  is typed in by a person at the gate.

The point of running it twice is to show exactly which rows the platform can create on its
own and which ones a human has to supply.

Identifiers below are written as readable labels (`ORG-NEXUS`, `SI-3`) for legibility. In the
database they are all UUIDs.

---

## The delivery

Elecbits Manufacturing has bought components and bare boards. One truck arrives carrying
**five cardboard boxes**:

- **Boxes 1 to 4** hold loose reels, tubes and bags of **five different components**,
  shuffled across the boxes with no relationship between a box and a part. Together they were
  meant to contain 4,000 pieces.
- **Box 5** holds **1,000 bare PCB panels** (each panel is a 4-up array of the same board,
  so 4,000 boards in total).

Two things go wrong, both deliberately, because they are the cases the schema exists to
handle:

1. One component is **short** — 1,000 pieces of a resistor were declared but only 800 are in
   the box.
2. One item was **never ordered** — box 3 also contains an unlabelled bag of 50 aluminium
   heatsinks that appear on no paperwork at all.

---

# Case A — vendor registered on the platform

## A.1 What already exists before the truck moves

These rows are created by the **vendor**, on the vendor's side of the platform, as part of
the normal order and dispatch flow. Receiving does not create them and does not modify them.

### `orders` — one row

| column | value |
| --- | --- |
| `id` | `ORD-0148` |
| `seller_org_id` | `ORG-NEXUS` (Nexus Components Pvt Ltd) |
| buyer org | `ORG-ELECBITS` (Elecbits Manufacturing) |

### `order_items` — six rows

| id | line_type | name | quantity | unit |
| --- | --- | --- | --- | --- |
| `OI-1` | part | STM32F407VGT6 | 500 | `NoS` |
| `OI-2` | part | GRM188R71H104KA93D | 2000 | `NoS` |
| `OI-3` | part | RC0603FR-0710KL | 1000 | `NoS` |
| `OI-4` | part | LM317T | 300 | `NoS` |
| `OI-5` | part | AP2112K-3.3TRG1 | 200 | `NoS` |
| `OI-6` | service (fab) | Main controller board rev C, 4-up panel | 1000 | `NoS` |

> `unit` on `order_items` is free text and every checkout flow in this repo writes the
> literal string `'NoS'`. That string is **not** a legal value of the `unit_of_measure`
> enum used by `inward_lines`, which accepts only `pcs` and `panel`. The receiving service
> must therefore translate it (`'NoS'` → `pcs`) rather than copy it. See the caveats at the
> end — this translation helper does not exist yet.

### `shipments` — one row

| column | value |
| --- | --- |
| `id` | `SH-7731` |
| `order_id` | `ORD-0148` |
| `org_id` | `ORG-ELECBITS` (the buyer) |
| `seller_org_id` | `ORG-NEXUS` |
| `tracking_number` | `TCI-884512` (the LR number) |
| `packages` (jsonb) | `{ "count": 5, "totalWeightKg": 41.2 }` |
| `expected_delivery_at` | 2026-09-16 |
| `status` | `dispatched` |

### `shipment_items` — six rows

This is the vendor's declaration of what they put in the truck.

| id | order_item_id | quantity | shipped_mpn | manufacturer |
| --- | --- | --- | --- | --- |
| `SI-1` | `OI-1` | 500 | STM32F407VGT6 | STMicroelectronics |
| `SI-2` | `OI-2` | 2000 | GRM188R71H104KA93D | Murata |
| `SI-3` | `OI-3` | 1000 | RC0603FR-0710KL | Yageo |
| `SI-4` | `OI-4` | 300 | LM317T | Texas Instruments |
| `SI-5` | `OI-5` | 200 | AP2112K-3.3TRG1 | Diodes Inc |
| `SI-6` | `OI-6` | 1000 | **NULL** | **NULL** |

`SI-6` has no MPN because a bare PCB does not have one. A manufacturer part number is
assigned by a component manufacturer to a catalogue part; a board is identified by the
buyer's own part number at a particular gerber revision. This single NULL is the reason the
`inward_lines_has_identity` rule had to be widened — see A.3, line 6.

---

## A.2 The moment of dispatch — rows the system writes with no human involved

The vendor calls `POST /orders/:orderId/shipments/:shipmentId/transition` and moves the
shipment to `dispatched`. Inside that one database transaction the backend writes the
receipt. **Nobody at Elecbits has done anything at this point, and the truck has not
arrived.**

### `inward_number_sequences` — one row, created or bumped

This is the counter that hands out receipt numbers. There is one row per organisation,
because a receipt is a document issued by whoever *receives* the goods — so every
organisation numbers its own receipts starting from 1, and two tenants both having an
`IN-000042` is correct rather than a collision.

| column | value | note |
| --- | --- | --- |
| `org_id` | `ORG-ELECBITS` | this is the primary key — one counter per org |
| `next_value` | `41` → `42` | bumped inside the same transaction, under a row lock |
| `prefix` | `IN-` | |

If the transaction rolls back, the number is released and the series stays gap-free.

### `inwards` — one row

| column | value | where it came from |
| --- | --- | --- |
| `id` | `IN-row` | generated |
| `org_id` | `ORG-ELECBITS` | the shipment's buyer — always the receiver |
| `vendor_org_id` | `ORG-NEXUS` | the shipment's seller |
| `vendor_name` | NULL | not needed; the sender is a real org |
| `shipment_id` | `SH-7731` | the consignment being received |
| `inward_number` | `IN-000042` | allocated from the counter above |
| `inward_number_key` | `in-000042` | trimmed and lowercased; this is what carries uniqueness |
| `order_id` | `ORD-0148` | read from the shipment |
| `project_id` | NULL | an ordinary purchase into stock is not for a project |
| `status` | `expected` | the default — nothing has arrived yet |
| `source` | `dispatch` | the default — records that this was a planned receipt |
| `kind` | `purchase` | the default — our own material, so it may become stock later |
| `expected_delivery_at` | 2026-09-16 | copied from the shipment |
| `expected_carton_count` | 5 | copied from `shipments.packages.count` |
| `arrived_at` | NULL | **empty on purpose** — the truck has not come |
| `vehicle_number` | NULL | same |
| `received_carton_count` | NULL | same |
| `created_by_membership_id` | **NULL** | NULL positively means "the system did this" |

`created_by_membership_id` being NULL is not missing data. The rule
`inwards_dispatch_has_no_author` enforces that a receipt with `source = 'dispatch'` must have
no author, which is what makes NULL *mean* "no human was involved" everywhere else in the
codebase.

### `inward_lines` — six rows, one per shipped line

| line_no | shipment_item_id | identified by | material_kind | unit | expected_qty | received_qty |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `SI-1` | `component_id = CMP-STM32` | `component` | `pcs` | 500 | NULL |
| 2 | `SI-2` | `component_id = CMP-GRM188` | `component` | `pcs` | 2000 | NULL |
| 3 | `SI-3` | `component_id = CMP-RC0603` | `component` | `pcs` | 1000 | NULL |
| 4 | `SI-4` | `component_id = CMP-LM317` | `component` | `pcs` | 300 | NULL |
| 5 | `SI-5` | `component_id = CMP-AP2112` | `component` | `pcs` | 200 | NULL |
| 6 | `SI-6` | `order_item_id = OI-6` | `pcb` | `panel` | 1000 | NULL |

Every one of these rows also carries `inward_id`, `org_id`, `shipment_id` and `order_id` as
copies, so the composite foreign keys can prove the shipped line belongs to *this* receipt's
consignment rather than to any consignment in the database.

`received_qty` is NULL on all six, and that is the correct state: nothing has been counted.
The rule `inward_lines_has_a_quantity` is satisfied by `expected_qty` alone.

**Line 6 is the interesting one.** It has no `component_id` (there is no catalogue row for a
custom board) and no `mpn` (a board does not have one). It identifies itself through
`order_item_id`, which reaches the order line's name and gerber reference. An earlier version
of the identity rule accepted only a catalogue row or an MPN, which would have made this
insert fail — and because all six lines are written in one transaction, the entire dispatch
would have been rejected.

### Nothing else is written

No GRN rows, no inventory rows. The material is not in the building.

---

## A.3 The truck arrives — a person updates what already exists

A store person at the gate opens the receipt `IN-000042` on screen and fills in what they
find. This is an **UPDATE** of existing rows, not an insert, which is the whole benefit of
the dispatch path.

### `inwards` — updated

| column | new value |
| --- | --- |
| `status` | `expected` → `in_progress` |
| `arrived_at` | 2026-09-17 09:40 IST |
| `vehicle_number` | `MH-12-KL-4471` |
| `received_carton_count` | 5 |
| `remarks` | `box 3 outer tape resealed` |

`arrived_at` is a day later than the promised `expected_delivery_at`. The difference between
those two columns is the vendor's on-time-delivery figure, which is why both are stored and
neither replaces the other.

### `inward_lines` — `received_qty` filled in

| line_no | part | expected_qty | received_qty | outcome |
| --- | --- | --- | --- | --- |
| 1 | STM32F407VGT6 | 500 | 500 | matches |
| 2 | GRM188R71H104KA93D | 2000 | 2000 | matches |
| 3 | RC0603FR-0710KL | 1000 | **800** | **short by 200** |
| 4 | LM317T | 300 | 300 | matches |
| 5 | AP2112K-3.3TRG1 | 200 | 200 | matches |
| 6 | Main controller board rev C | 1000 | 1000 | matches |

The shortfall on line 3 is simply recorded. The database does not refuse it and does not
try to resolve it — a discrepancy between what the vendor declared and what the gate counted
is a claim somebody has to raise, not a reason to reject the write.

### `inward_lines` — one row INSERTED by hand

The unlabelled bag of heatsinks was on no paperwork, so no row exists for it. The store
person adds one at the next free line number.

| column | value | why |
| --- | --- | --- |
| `line_no` | 7 | `MAX(line_no) + 1` for this receipt |
| `shipment_item_id` | NULL | nothing was dispatched against it |
| `shipment_id` | NULL | |
| `order_item_id` | NULL | nothing was ordered |
| `order_id` | NULL | |
| `component_id` | NULL | no catalogue match |
| `mpn` | NULL | no marking on the bag |
| `description` | `aluminium heatsinks, unlabelled bag` | this is the only identity available |
| `material_kind` | **NULL** | the enum has only `component` and `pcb`; a heatsink is neither |
| `unit` | `pcs` | |
| `expected_qty` | **NULL** | nothing was promised |
| `received_qty` | 50 | what was counted |
| `created_by_membership_id` | `MBR-store-01` | a person did this, so it is not NULL |

This row is what the free-text `description` branch of the identity rule is for. It also
shows why `material_kind` must stay nullable: forcing a classification at the door would
block a receipt over a taxonomy question.

### `inwards` — verified

Once the counts and documents are done, a second person (a different permission,
`inward:verify`) signs it off:

| column | value |
| --- | --- |
| `status` | `in_progress` → `verified` |
| `verified_at` | 2026-09-17 11:05 IST |
| `verified_by_membership_id` | `MBR-stores-lead` |

This is the point a GRN may be cut.

---

## A.4 Cutting the GRN — one document, one label per package

Now somebody opens the boxes and reads the labels on the individual reels and bags. This is
where the material stops being a count and becomes specific physical objects.

The five components arrived as **six separate packages** (the 2,000 Murata capacitors came as
two reels of 1,000), the boards as **four shrink-wrapped stacks** of 250 panels, and the
heatsinks as one bag. That is **eleven packages, so eleven printed labels**.

### `grn_number_sequences` — one row, created or bumped

Same design as the receipt counter: one row per organisation, primary key `org_id`, bumped
inside the insert transaction. A GRN is issued by the receiver, so each organisation numbers
its own from 1.

### `grns` — one row

| column | value |
| --- | --- |
| `id` | `GRN-row` |
| `org_id` | `ORG-ELECBITS` |
| `inward_id` | `IN-row` |
| `grn_number` | `GRN-000031` |
| `grn_number_key` | `grn-000031` |
| `status` | `draft`, then `issued` when the labels are printed |
| `created_by_membership_id` | `MBR-iqc-01` |

There is no `received_at` column. The "Received Date" printed on every label is
`inwards.arrived_at`, one join away — a GRN covers exactly one receipt and therefore exactly
one arrival, so storing a second copy could only disagree with the first.

If the boxes had been opened over two days, this would be **two** GRN rows against the same
`inward_id`. That is allowed on purpose; `inward_id` is indexed but deliberately not unique.

### `grn_lines` — eleven rows, one per physical package

| line_no | inward_line_id | what it is (read through the inward line) | lot_number | received_qty |
| --- | --- | --- | --- | --- |
| 1 | 1 | STM32F407VGT6 | `LOT-STM-A45678` | 500 |
| 2 | 2 | GRM188R71H104KA93D | `MUR-2549K1` | 1000 |
| 3 | 2 | GRM188R71H104KA93D | `MUR-2549K1` | 1000 |
| 4 | 3 | RC0603FR-0710KL | `YAG-J8871` | 800 |
| 5 | 4 | LM317T | NULL | 300 |
| 6 | 5 | AP2112K-3.3TRG1 | `DIO-5512` | 200 |
| 7 | 6 | Main controller board rev C | `PNL-C-0917` | 250 |
| 8 | 6 | Main controller board rev C | `PNL-C-0917` | 250 |
| 9 | 6 | Main controller board rev C | `PNL-C-0917` | 250 |
| 10 | 6 | Main controller board rev C | `PNL-C-0918` | 250 |
| 11 | 7 | aluminium heatsinks | NULL | 50 |

Four things this table demonstrates:

- **The part name is not stored here.** Column 3 above is not a column in `grn_lines` — it is
  read by joining `inward_line_id`. `grn_lines` holds no MPN, manufacturer, description, unit
  or material kind of its own, so those can never disagree with what the gate recorded.
- **One counted line becomes several packages.** Inward line 2 becomes GRN lines 2 and 3;
  inward line 6 becomes GRN lines 7 to 10. This is the reason the table exists separately.
- **The lot repeats across rows and that is accepted.** Lines 2 and 3 share `MUR-2549K1`;
  lines 7 to 9 share `PNL-C-0917` while line 10 came from a different fab lot. The lot is a
  column with an index on `(org_id, lot_number)`, not a parent table, because everything else
  interesting — physical condition, and eventually storage location — is a fact about one
  package.
- **A lot number is optional.** Line 5 is a loose bag with no lot marking, and line 11 is an
  unlabelled bag. Receiving is not blocked over a missing label.

`accepted_qty` and `rejected_qty` are **NULL on all eleven rows** at this point. NULL means
"not yet judged", which is deliberately different from a judged zero.

### The reconciliation check

This is the query the per-package split exists to make answerable:

```sql
SELECT il.line_no,
       il.received_qty                AS counted_at_gate,
       COALESCE(SUM(gl.received_qty), 0) AS labelled
FROM inward_lines il
LEFT JOIN grn_lines gl ON gl.inward_line_id = il.id
WHERE il.inward_id = :inwardId
GROUP BY il.line_no, il.received_qty;
```

| line_no | counted_at_gate | labelled | |
| --- | --- | --- | --- |
| 1 | 500 | 500 | ok |
| 2 | 2000 | 2000 | ok (1000 + 1000) |
| 3 | 800 | 800 | ok |
| 4 | 300 | 300 | ok |
| 5 | 200 | 200 | ok |
| 6 | 1000 | 1000 | ok (250 × 4) |
| 7 | 50 | 50 | ok |

Any row where these two differ means a package was received but never labelled, or a label
was printed for material nobody counted. **Note that the database does not enforce this** —
a `CHECK` constraint can only look at one row, so nothing stops the labelled total exceeding
the counted total. The GRN service has to check it.

### After inspection

Once inspection happens, `accepted_qty` and `rejected_qty` are filled in per package. For
example, if the single Yageo reel turned out to be water-stained:

| line_no | received_qty | accepted_qty | rejected_qty |
| --- | --- | --- | --- |
| 4 | 800 | 0 | 800 |

Recording this per package rather than per line is the whole point: to quarantine, tag and
return the reel, somebody has to know it was *that* reel. "200 of 4,000 rejected" cannot be
acted on by a person standing in a warehouse.

---

# Case B — vendor not on the platform

Now the identical truck arrives, but the supplier is **Shakti Electronics**, a shop on
Lamington Road with no account on the platform. There is no purchase order in the system and
no dispatch record.

## B.1 What does not exist, and why

| table | Case A | Case B | reason |
| --- | --- | --- | --- |
| `orders` | `ORD-0148` | **no row** | `orders.seller_org_id` is `NOT NULL`, so an order can only name an organisation that exists on the platform. Shakti has no organisation row, so no order row can be created for them. |
| `order_items` | 6 rows | **no rows** | there is no order to hang them on |
| `shipments` | `SH-7731` | **no row** | a shipment is created by the vendor on the platform |
| `shipment_items` | 6 rows | **no rows** | same |

That first row is the consequence most easily missed. It means that in Case B,
`inwards.order_id` and `inward_lines.order_item_id` **must both be NULL**. The columns are
not for "the vendor is offline" — they are for "we have an order on the platform but no
dispatch record behind this delivery", which is a different and less common situation. (That
variant is described in B.5.)

## B.2 `inwards` — created by hand

Nothing exists in advance, so the store person creates the receipt while the truck is at the
door. There is no `expected` phase at all — the goods are already here.

| column | value | difference from Case A |
| --- | --- | --- |
| `org_id` | `ORG-ELECBITS` | same — always the receiver |
| `vendor_org_id` | **NULL** | Shakti is not an organisation on the platform |
| `vendor_name` | `Shakti Electronics, Lamington Road` | **the sender's identity is now free text** |
| `shipment_id` | **NULL** | no dispatch record |
| `order_id` | **NULL** | no order can exist (see B.1) |
| `inward_number` | `IN-000043` | allocated the same way, from the same per-org counter |
| `status` | `in_progress` | set directly; it was never `expected` |
| `source` | **`manual`** | must be set explicitly — the column defaults to `dispatch` |
| `kind` | `purchase` | |
| `expected_delivery_at` | **NULL** | nobody promised a date through the platform |
| `expected_carton_count` | 5 | keyed from the delivery challan, if the store bothers |
| `arrived_at` | 2026-09-17 09:40 IST | filled in immediately, not days later |
| `received_carton_count` | 5 | counted |
| `created_by_membership_id` | **`MBR-store-01`** | a person did this, so this is never NULL |

Two rules interact here and are worth understanding:

- `inwards_has_sender` requires that at least one of `vendor_org_id` or `vendor_name` is
  filled in. A receipt from nobody at all is refused. Case B satisfies it with the name.
- `inwards_dispatch_has_shipment` requires that if `source = 'dispatch'` then `shipment_id`
  must be present. Because `source` **defaults to `dispatch`**, a manual receipt that forgets
  to set `source = 'manual'` will be rejected by the database rather than silently recorded as
  a planned receipt.

**The cost of the free-text vendor name:** rejections against this receipt cannot roll up
into a supplier quality rating, because there is no organisation to attribute them to. The
intended follow-up is to link `vendor_org_id` later if Shakti is ever onboarded, which is why
the column stays editable.

## B.3 `inward_lines` — all seven created by hand

Every pointer that Case A filled in automatically is NULL here.

| line_no | shipment_item_id | order_item_id | identified by | material_kind | unit | expected_qty | received_qty |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | NULL | NULL | `component_id = CMP-STM32` | `component` | `pcs` | 500 | 500 |
| 2 | NULL | NULL | `component_id = CMP-GRM188` | `component` | `pcs` | 2000 | 2000 |
| 3 | NULL | NULL | `component_id = CMP-RC0603` | `component` | `pcs` | 1000 | 800 |
| 4 | NULL | NULL | `component_id = CMP-LM317` | `component` | `pcs` | 300 | 300 |
| 5 | NULL | NULL | `mpn = 'AP2112K-3.3TRG1'` | `component` | `pcs` | 200 | 200 |
| 6 | NULL | NULL | **`description` only** | `pcb` | `panel` | 1000 | 1000 |
| 7 | NULL | NULL | `description` only | NULL | `pcs` | NULL | 50 |

How each line establishes its identity, and why it matters:

- **Lines 1 to 4** still get a `component_id`. `components` is the *global* MPN catalogue,
  shared by all organisations and independent of who sold the part — so a store person typing
  `STM32F407VGT6` can still match it. The catalogue link does not require the vendor to be on
  the platform.
- **Line 5** is a part the catalogue has never seen. It is identified by the printed
  `mpn` and `manufacturer` as free text. Receiving is never blocked because the catalogue is
  incomplete.
- **Line 6 is the important one.** In Case A the bare board identified itself through
  `order_item_id`, which carried the part number and gerber revision. In Case B there is no
  order, so that pointer is unavailable — and a board has no MPN and no catalogue row. The
  **only** remaining identity is free text, e.g.
  `description = 'Main controller board rev C, 4-up panel, per Shakti challan 8871'`. This is
  exactly why the identity rule has a `description` branch, and why removing it would make
  offline board receipts impossible.

**Where `expected_qty` comes from now.** In Case A it was copied from the vendor's dispatch
declaration. In Case B there is no such declaration in the system. The store person can key
the quantities from the paper delivery challan, which is what the table above assumes, and
that is what makes the shortfall on line 3 visible as 1,000 expected against 800 received.
If they only count, `expected_qty` stays NULL on every line and the `received_qty` alone
satisfies `inward_lines_has_a_quantity` — but then no shortfall can be detected, because
nothing recorded what was supposed to be there.

## B.4 `grns` and `grn_lines` — identical to Case A

This is the payoff of putting the identity on `inward_lines` and nothing on `grn_lines`. The
GRN is created by a person in both cases and looks exactly the same: one `grns` row, eleven
`grn_lines` rows, each pointing at an `inward_line_id` and carrying its own lot number and
quantity.

Nothing in `grn.ts` branches on whether the vendor was on the platform, because nothing in
`grn_lines` refers to a shipment or an order. It only ever refers to the receipt.

## B.5 The third case — on-platform vendor, no dispatch record

Worth naming because it is the case `order_id` actually exists for, and it sits between the
two above.

The vendor **is** registered (so `ORD-0148` and its `order_items` exist), but they shipped
without transitioning the shipment on the platform — they forgot, or their internet was
down, or they simply do not use that screen.

| column | value |
| --- | --- |
| `vendor_org_id` | `ORG-NEXUS` (a real organisation) |
| `vendor_name` | NULL |
| `shipment_id` | **NULL** (no dispatch record) |
| `order_id` | **`ORD-0148`** (the order does exist) |
| `source` | `manual` |
| `created_by_membership_id` | `MBR-store-01` |

Here `inward_lines` can set `order_item_id` and the board on line 6 identifies itself
properly again. "Ordered 5,000, received 4,800 across two deliveries" is answerable, and
rejections do roll up into Nexus' supplier quality rating.

Note that the two doc comments in `inward.ts` describing `order_id` currently say it serves
an *offline supplier*. That is inaccurate — it serves this case, where the supplier is on the
platform but the dispatch is not.

---

# Summary: who creates what

| table | Case A (on-platform, dispatched) | Case B (off-platform) |
| --- | --- | --- |
| `orders`, `order_items` | vendor, earlier in the order flow | **cannot exist** |
| `shipments`, `shipment_items` | vendor, at pick and pack | **cannot exist** |
| `inward_number_sequences` | **system**, on dispatch | **system**, on manual create |
| `inwards` | **system**, on dispatch (`source = dispatch`, no author) | **person** at the gate (`source = manual`, author set) |
| `inward_lines` — planned lines | **system**, one per `shipment_item` | **person**, all of them |
| `inward_lines` — unexpected lines | person, at `MAX(line_no) + 1` | person, same way |
| arrival columns on `inwards` | person, as an UPDATE | person, in the initial INSERT |
| `received_qty` on `inward_lines` | person, as an UPDATE | person, in the initial INSERT |
| verification columns | person (a second person, `inward:verify`) | same |
| `grn_number_sequences` | **system**, when the GRN is cut | same |
| `grns` | person | same |
| `grn_lines` | person, one per physical package | same |
| `accepted_qty` / `rejected_qty` | person, after inspection | same |

**The only real difference is how much is pre-filled.** In Case A the system supplies the
sender, the consignment, the order, all six planned lines and their expected quantities
before anyone at Elecbits touches a screen. In Case B a person supplies all of it, and the
receipt permanently carries a text vendor name instead of a link to an organisation.

**Everything from the GRN onward is identical.** That is not a coincidence — it is the result
of `grn_lines` holding no identity of its own and pointing only at `inward_line_id`.

---

# What is deliberately not created by either path

- **`inventory_items` and stock.** Nothing in this example touches inventory. All eleven
  packages are still uninspected material in the receiving area. Stock is incremented once,
  much later, when a package passes inspection and is posted — and that step does not exist
  yet.
- **IQC records.** The sampling plan, sample size, accept and reject numbers under ANSI/ASQ
  Z1.4, and the inspector's identity all belong to IQC tables that have not been built.
  `accepted_qty` and `rejected_qty` on `grn_lines` record only the *outcome* per package.
- **A free-issue receipt.** "Free issue" is material a customer sends us to build with, which
  stays their property and must never become our stock. It is always `kind = 'free_issue'`,
  always requires a `project_id`, and **can only ever be a manual receipt** — the foreign key
  `inwards_shipment_fk` assumes the receiving org is the shipment's buyer, whereas on free
  issue the receiver is the seller, exactly reversed, so the automatic dispatch path would
  reject the row.
- **An audit trail.** There is no `audit_log` table anywhere in this repository yet, even
  though the house rules require consequential changes to write one in the same transaction.

---

# Caveats on this document

Everything above describes the schema as written in `src/db/schema/inward.ts` and
`src/db/schema/grn.ts`. Three things are not yet true in practice:

1. **No migration has been generated** for `inwards`, `inward_lines`, `grns`, `grn_lines` or
   either sequence table. Postgres has never seen this DDL, so none of it is validated.
2. **No service, repository, route or endpoint exists.** The dispatch trigger described in
   A.2 is where this code will go — `POST /orders/:orderId/shipments/:shipmentId/transition`
   in `src/features/orders/orders.vendor.routes.ts` — but it does not write receipts today.
3. **The `'NoS'` unit translation helper does not exist.** Until it does, copying
   `order_items.unit` into `inward_lines.unit` would fail, because `'NoS'` is not a member of
   the `unit_of_measure` enum.

Two rules in this document are enforced by the service and **not** by the database, because a
`CHECK` constraint cannot compare rows across tables:

- the labelled total per inward line must not exceed the counted total (A.4);
- a GRN should only be cut against a receipt that has been verified.
