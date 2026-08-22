# 14 · Assembly Quotes — plan

Platform staff and vendors quote a customer's **assembly project**; the chosen quote's amount
is what the assembly checkout charges (today `assembly.checkout.ts` bills a placeholder
`DUMMY_ASSEMBLY_AMOUNT`).

Shape mirrors the component-sourcing quote model (`src/db/schema/quotes.ts`): a **parent** row
per project holding the client's selection, **child** rows holding the actual priced quotes,
and — because a quoting org's members each quote and the org's admin forwards one — a middle
**org-selection** row. Every "which one is chosen" is a single FK pointer, not an `is_selected`
flag to flip on two rows, so exactly-one-selected is structural.

---

## The selection is THREE tiers

1. **Offer** — one priced quote by one person (a `membership`). Many per project. Within a
   vendor org, several team members each add one; the platform org's staff likewise.
2. **Org forward** — the quoting org's admin picks ONE of its members' offers to send to the
   client. One per (project, quoting org). This is the new table the requirement calls for.
3. **Client accept** — the customer (or a platform admin acting for them) picks ONE of the
   forwarded *submissions* (org-selection rows). One per project — lives on the parent as
   `accepted_org_selection_id` (FK → the org-selection, so the client can only accept something
   an org actually forwarded; the offer is reached through it).

```
project
└─ assembly_quotes (1 per project) ── accepted_org_selection_id ──┐  (tier 3: client accepts a submission)
   ├─ assembly_quote_offers (per member)          ← tier 1: raw quotes
   └─ assembly_quote_org_selections (per quoting org) ◀───────────┘
        └─ selected_offer_id ── one of THIS org's offers            (tier 2: org forwards)
```

So the client only ever accepts a submission some org has forwarded; the vendor admin decides
which of the team's offers that submission points to.

---

## Review of the proposed schema

The two-table split (parent + child offers) is right and matches the house pattern. Changes:

1. **Offer uniqueness is per *member*, not per org.** With team members each quoting, "can't
   add twice, only modify" applies to the **person**: one offer per `(assembly_quote_id,
   quoted_by_membership_id)`. `quoted_by_membership_id` is the uniqueness key (and provenance),
   `set null` on delete — a departed member's offer is orphaned, not deleted (a unique index
   ignores nulls, so it never blocks a new one). Keep **`quoted_by_org_id`** (notNull, durable)
   for grouping offers by org and for the org-selection to reference — this is the field your
   proposal was missing.

2. **The new table `assembly_quote_org_selections`** holds tier 2. One row per quoting org per
   project, pointing at the member offer that org forwards. `unique(assembly_quote_id,
   quoted_by_org_id)` makes "one forwarded quote per org" structural; the pointer makes
   swapping the forwarded offer a single UPDATE. (This uniformly covers vendor orgs *and* the
   platform org — if only one platform staffer quotes, its org-selection just points at that
   one offer.)

3. **Two orgs on the child, named clearly.** `org_id` (denormalized) is the **customer** org
   that owns the project; `quoted_by_org_id` is the **vendor/platform** org that authored the
   quote. Almost always different — both are deliberate.

4. **Money is integer minor units (`bigint`)**, like `orders`/`payments`. `cost_breakdown`
   (jsonb) holds the line detail as entered; the service computes cached `subtotal`/`total`.

5. **Tenant integrity via composite FK** `(project_id, org_id) → assembly_projects(id, org_id)`
   on every table (unfalsifiable customer org + guarantees the project is assembly-kind).
   Prerequisite: add `unique('uq_assembly_projects_id_org').on(id, org_id)` to
   `assembly_projects` (mirrors `uq_projects_id_org`).

6. **Circular FKs** — `assembly_quotes.accepted_org_selection_id →
   assembly_quote_org_selections.id` `set null`, and `assembly_quote_org_selections.selected_offer_id
   → assembly_quote_offers.id` `set null`; the child `assembly_quote_id` FKs reference the parent
   `cascade`. The parent↔org-selection pair is the circular one — `set null` on the parent's
   pointer breaks it for deletes.

### Open questions (decide before the API, not before the schema)

- **Assignment.** "The vendor admin assigns the project to team members" — do we *restrict*
  quoting to assigned members (needs a small `assembly_quote_assignments` table:
  project × membership), or may any member of a quoting org quote? Modelled as open for now;
  add the assignment table if quoting must be gated.
- **`subtotal` vs `total` delta** — tax, or a platform **margin/markup** on the vendor cost?
  If markup, add an explicit `margin_bps` rather than burying it in the gap.
- **Customer-facing read** — does the customer see raw `cost_breakdown` + who quoted, or only
  the forwarded total? (Vendor identity / margin may be internal.)

---

## Final schema

New in `src/db/schema/assembly-quotes.ts`. Money in paise (`bigint` mode `number`).

### `assembly_quotes` — parent (one per assembly project)

| column             | type                          | notes |
|--------------------|-------------------------------|-------|
| `id`               | uuid PK, default random       | |
| `project_id`       | uuid notNull                  | the assembly project |
| `org_id`           | uuid notNull                  | the **customer** org (project owner), denormalized |
| `accepted_org_selection_id`| uuid, FK → `assembly_quote_org_selections.id` `set null` | **tier 3**: the forwarded submission the client accepted |
| `created_at` / `updated_at` | timestamptz notNull default now | |

- Composite FK `(project_id, org_id) → assembly_projects(id, org_id)` `cascade`.
- `unique('uq_assembly_quotes_project').on(project_id)` — one quote sheet per project
  (get-or-created on the first offer).

### `assembly_quote_offers` — child (one per quoting team member)

| column                   | type                              | notes |
|--------------------------|-----------------------------------|-------|
| `id`                     | uuid PK                           | |
| `assembly_quote_id`      | uuid notNull, FK → `assembly_quotes.id` `cascade` | parent |
| `project_id`             | uuid notNull                      | denormalized (customer project) |
| `org_id`                 | uuid notNull                      | **customer** org, denormalized |
| `quoted_by_org_id`       | uuid notNull, FK → `organizations.id` | the **vendor/platform** org |
| `quoted_by_membership_id`| uuid, FK → `memberships.id` `set null` | the person; uniqueness key + provenance |
| `currency`               | char(3) notNull default INR       | |
| `cost_breakdown`         | jsonb notNull                     | frozen line detail, Zod-validated |
| `subtotal_amount`        | bigint (number) notNull           | minor units |
| `total_amount`           | bigint (number) notNull           | minor units; charged when this offer is accepted |
| `note`                   | text                              | optional |
| `created_at` / `updated_at` | timestamptz notNull default now | |

- Composite FK `(project_id, org_id) → assembly_projects(id, org_id)` `cascade`.
- **`unique('uq_assembly_quote_offer_member').on(assembly_quote_id, quoted_by_membership_id)`**
  — one quote per team member (add-once, then modify).
- `index` on `assembly_quote_id`, `quoted_by_org_id`.

### `assembly_quote_org_selections` — the org's forwarded pick (one per quoting org)

| column                    | type                              | notes |
|---------------------------|-----------------------------------|-------|
| `id`                      | uuid PK                           | |
| `assembly_quote_id`       | uuid notNull, FK → `assembly_quotes.id` `cascade` | parent |
| `project_id`              | uuid notNull                      | denormalized |
| `org_id`                  | uuid notNull                      | **customer** org, denormalized |
| `quoted_by_org_id`        | uuid notNull, FK → `organizations.id` | the vendor/platform org doing the forwarding |
| `selected_offer_id`       | uuid, FK → `assembly_quote_offers.id` `set null` | **tier 2**: the member offer this org forwards |
| `selected_by_membership_id`| uuid, FK → `memberships.id` `set null` | the org admin who forwarded |
| `created_at` / `updated_at` | timestamptz notNull default now | |

- Composite FK `(project_id, org_id) → assembly_projects(id, org_id)` `cascade`.
- **`unique('uq_assembly_quote_org_selection').on(assembly_quote_id, quoted_by_org_id)`** —
  one forwarded quote per org per project.
- App rule (service, not DB): `selected_offer_id` must belong to an offer whose
  `quoted_by_org_id` equals this row's `quoted_by_org_id` (an org can only forward its own).

---

## Behaviour & rules

- **Add vs modify (offer):** the unique index is the enforcement — a member's first `POST`
  creates their offer; a second from the *same member* 409s → they `PATCH` to modify. Different
  members of the same org each get their own.
- **Vendor forwards (tier 2):** the vendor admin sets `assembly_quote_org_selections` for its
  org to one of its members' offers (upsert on `(quote, quoted_by_org_id)`).
- **Client accepts (tier 3):** setting `assembly_quotes.accepted_org_selection_id` to one
  org-selection row is the accept — one column ⇒ exactly one, and the FK guarantees it's a
  forwarded submission. Nuance: it auto-follows if that org later swaps its forwarded offer —
  lock/snapshot on accept if the accepted price must freeze.
- **Parent lifecycle:** get-or-create the `assembly_quotes` row on the first offer (unique on
  `project_id` closes the concurrent-create race).
- **Checkout tie-in:** the assembly checkout contributor follows
  `accepted_org_selection_id → selected_offer_id → total_amount` instead of
  `DUMMY_ASSEMBLY_AMOUNT`; errors cleanly if nothing is accepted.

## Authorization (write path)

- **Platform** staff: god-mode (`loadPlatformMembership`); `quoted_by_org_id` = platform org.
- **Vendor** org member: may quote only projects of customers the vendor has an active
  `org_relationships` link with; `quoted_by_org_id` = the vendor org. Forwarding (tier 2) is
  gated to that org's admins/owners (`requireRole`). Vendor endpoints land when the vendor tree
  is built out — platform first.
- Every write is attributed (`quoted_by_org_id` + `quoted_by_membership_id`).

---

## Execution plan

1. **Schema** — add `unique(id, org_id)` to `assembly_projects`; add the three tables in
   `src/db/schema/`; export from the barrel. `npm run db:generate --name add-assembly-quotes`,
   review SQL, commit migration + meta.
2. **Feature module** `src/features/assembly-quotes/` — repository (get-or-create parent,
   upsert-offer-by-member, upsert-org-selection, set client selection), service (the rules +
   409-on-duplicate + auth), Zod schema (`cost_breakdown` + create/modify/forward/accept), dto,
   docs.
3. **Routes (platform first)** — under `…/assembly/quotes`: `POST`/`PATCH` an offer, `PUT
   …/forward` (org selection), `PUT …/accept` (client selection), `GET` (offers + selections
   for a project). Gated by `loadPlatformMembership → loadTargetOrg`. Vendor routes later.
4. **Checkout** — swap `DUMMY_ASSEMBLY_AMOUNT` for the accepted offer's `total_amount`.
5. **Docs** — register under the assembly-quotes tag; verify `/docs`.

Confirm before step 2: the assignment question, the `subtotal`↔`total` delta (`margin_bps`?),
and the customer-facing read.
