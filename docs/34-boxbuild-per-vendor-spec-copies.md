# Box build: giving each vendor its own copy of a changed spec

**Status:** implemented on `fix/box-build` (migrations `0090`, `0091`). Sections 7, 8, 11 and 12 below
reflect what was built; the deviations from the first proposal are listed at the end.
**Who this is for:** anyone on the team, technical or not. Code names appear only where
someone will need to find them.

---

## 1. The problem in plain words

A customer fills in a form describing what they want built. We call each part of that form
a **section** (enclosure, firmware, and so on). Once the customer submits, several vendors
receive the same form and each one:

- reads it,
- gives a verdict on each section (approve, reject, or "please change this"),
- and prices it, sending a quote to the customer.

Today there is **one shared copy** of each section. Imagine:

1. Vendor A and Vendor B both approve the enclosure section, and both send quotes.
2. Vendor B then asks the customer to change the enclosure.
3. The customer edits the one shared copy.

Now the enclosure is different from what Vendor A approved and priced. But nothing tells
Vendor A. Its approval still says "approved", and its quote is still on the table. The
customer could even accept that quote, although it was priced against a spec that no
longer exists.

The system also has no record of *which version* of the spec a verdict was given against,
so it cannot even notice that an approval has gone out of date.

## 2. What is already fixed

If the customer has already **accepted** a quote, or a purchase order is in progress,
section edits are already blocked (commit `59eada7`, see
[`32-boxbuild-section-commercial-lock.md`](./32-boxbuild-section-commercial-lock.md)).

What is still open is everything **before** acceptance: approvals from other vendors that
go stale, and quotes that were forwarded but not yet accepted.

## 3. The idea: one original, plus a private copy only where needed

Instead of everyone sharing one editable spec:

- The spec the customer submitted is the **original**. After submission it never changes.
- If a vendor asks for a change, the customer's answer is saved as a **copy for that
  vendor only**.
- Every vendor who has no copy simply sees the original.

So a change requested by Vendor B changes what **Vendor B** sees, and nobody else. Vendor
A's approval and quote stay valid, because Vendor A's spec did not change.

The rule for "what does this vendor see" is one line:

> The vendor's own copy if it has one, otherwise the original.

We call that the **effective spec**.

We deliberately do **not** make a copy for every vendor at submit time. A missing copy
means "same as the original". That way nothing has to be created when a vendor is added
late, and copies exist only where something really differs.

## 4. What changes in the database

### 4.1 The original stays where it is

`boxbuild_sections` keeps its existing `data` and `version` columns and they now mean "the
original". Before submission the customer edits them exactly as today. After submission
they are frozen.

(We keep the column name `data` rather than renaming it to `original_specs`, because a
rename touches every reader and changes no behaviour. It can be renamed if the team prefers
the name to say so.)

### 4.2 A new table for the vendor copies

`boxbuild_section_vendor_specs` — one row per vendor per section, only when that vendor's
version differs from the original.

| Column | What it holds |
| --- | --- |
| `id` | Row id |
| `section_id` | Which section this copy changes |
| `project_id`, `org_id` | The project and the customer org that owns it |
| `vendor_org_id` | The vendor this copy belongs to |
| `data` | The vendor's version of the section |
| `handled_by` | Same meaning as on the section |
| `version` | Starts one above the original's version, then goes up by one with every save |
| `updated_by_membership_id`, `created_at`, `updated_at` | Who changed it and when |

It is unique on `(vendor_org_id, section_id)`, so a vendor can only ever have one copy of a
given section.

### 4.3 Reviews learn which version they were given against

`boxbuild_section_reviews` gets a new column, `reviewed_version`: the version of the
effective spec at the moment the vendor gave its verdict.

A verdict is **out of date** when `reviewed_version` is not equal to the vendor's current
effective version. We compare with "not equal" rather than "older than", so that going back
to the original can never hide a change.

Existing verdicts are filled in with their section's current version when the migration
runs, so nothing suddenly looks out of date the day it ships.

### 4.4 A review belongs to an organization, not a person

A review, and a vendor copy, belong to the **vendor organization**. The person who clicked
the button is recorded only for attribution. So two people at the same vendor share one
verdict, and if the relationship with the vendor ends, every member loses access together.

## 5. When things are written

The new table is written in exactly one situation: **the customer saves a copy for a
vendor**, after submission, in response to that vendor asking for changes (or rejecting).

Nothing else writes it:

- Before submission the customer edits the original directly, and no copies exist.
- Submitting copies nothing.
- A vendor approving, rejecting or asking for changes only writes its own verdict, never a
  spec.

## 6. When things are read

Whenever something needs to know "what does this vendor see or agree to", it reads the
effective spec.

| Who or what | Why it reads the effective spec |
| --- | --- |
| The vendor's review screen | Shows the vendor its own spec and version |
| A vendor approving, rejecting or asking for changes | Records which version it gave the verdict against |
| The customer's per-vendor review view | Shows each vendor's version and whether its verdict is out of date |
| A vendor downloading a customer file | Checks the file is named in that vendor's own spec |
| Accepting a quote, issuing a PO, checkout | The accepted vendor's effective spec is the agreed spec |

The customer's normal section list reads **only the original**. Which vendors have their own
copy is in the per-vendor review (`GET …/reviews`).

## 7. Where the new request goes

On the **customer** side, in `boxbuild.routes.ts`, mounted at
`/api/v1/customer/orgs/:orgId/boxbuild`. Sections are saved on two different paths today
(whole-product sections and per-board sections), so there are two new paths:

| Kind of section | Existing save | New save for a vendor's copy |
| --- | --- | --- |
| Whole product | `PATCH /projects/:projectId/sections/:section` | `PATCH /projects/:projectId/sections/:section/vendor-specs` |
| Per board | `PATCH /projects/:projectId/boards/:boardIndex/sections/:section` | `PATCH /projects/:projectId/boards/:boardIndex/sections/:section/vendor-specs` |

The request body is `{ vendorOrgId: "<uuid>", data: {...} }` — one vendor per save, because
each vendor's copy has its own version. Answering two vendors is two calls.

After submission, the **old** save paths refuse every edit, because the original is frozen.
Changes go through the new paths only.

The work is split across the usual layers: two thin controller handlers, one new service
function next to `saveSection`, the write itself in the repository, and both routes
documented in `boxbuild.docs.ts`.

## 8. What happens inside one save of a vendor copy

All of this happens in a single database transaction, so it either fully happens or not at
all:

1. **Lock the project's commercial state**, then check that no quote has been accepted and
   no purchase order is active. This also fixes a small timing gap in the existing check,
   which happens just before the write rather than together with it.
2. **Check the vendor** currently has `changes_requested` or `rejected` on that section.
   Nobody gets a copy they did not ask for.
3. **Create or update the copy** for that vendor, at the next version number.
4. **Withdraw only that vendor's forwarded quote** and set its RFQ status back to pending.
   Its quote was priced against the old spec, so it must be redone. Every other vendor's
   quote and approval stays valid.
5. **Leave the vendors' verdicts as they are.** They still have to look at the change. The
   verdict now shows as out of date, because the version moved on.
6. **Share any attached files** onto the project, as saving a section does today.

## 9. Who is allowed to do what

- **Vendor side:** anyone in the vendor org can approve, reject or ask for changes. There is
  no owner-only rule, and that stays. Only forwarding a finished quote is owner-only.
- **Customer side:** anyone in the customer org can edit a section today, and only accepting
  a quote is owner-only.
- **Proposed rule for the new save:** any customer member may save a vendor's copy, **but if
  that vendor has a forwarded quote, only an owner may do it** (otherwise the save is
  refused with a clear error). Withdrawing a vendor's priced quote wipes out that vendor's
  work, and the same rule already applies to accepting a quote.

## 10. A worked example

| Step | Original | Vendor A | Vendor B |
| --- | --- | --- | --- |
| Customer submits | v1 | sees v1 | sees v1 |
| A approves, B asks for changes | v1 | approved at v1 | changes requested at v1 |
| Customer saves a copy for B | v1, frozen | still v1, still approved, quote untouched | own copy at v2, quote withdrawn |
| B looks again and approves | v1 | unchanged | approved at v2 |

Vendor A is never disturbed, which was the original bug.

## 11. Things this changes that the team should know

- **It reverses a documented decision.** The comments in `src/db/schema/boxbuild.ts` and in
  the reviews service say the spec is deliberately *not* copied per vendor, so that specs
  cannot drift apart. With this design, drift is intended: the spec of record is whichever
  vendor's version ends up accepted. Those comments must be rewritten.
- **The frontend contract changes.** Editing after submission moves to the new paths, and the
  "sections reopened for editing" list becomes per vendor. The frontend has to ship together
  with this.
- **A vendor asking for changes now reopens only its own copy.** This also narrows the
  "send all back" gesture (see item 3 in
  [`33-boxbuild-review-open-questions.md`](./33-boxbuild-review-open-questions.md)) to one
  vendor rather than the whole form.
- **BOM sets for component sourcing** are copied onto the project row today, so they only
  reflect the original. Every place that reads them after submission must be checked and,
  where it means "for this vendor", switched to the effective spec.
- **A copy is never deleted, even when it equals the original.** Deleting it and later
  creating a new one would restart the version count, and a verdict stamped at the old number
  would then read as current against different content. Versions only ever rise.

## 12. Open decisions

1. **Version history.** Keep only the current copy and its version number, or keep every past
   version too? History would need a separate append-only table. The repo has no
   `audit_log` table today.
2. **Show the original next to a vendor's own copy** so the screen can highlight what
   changed? (A vendor never sees another vendor's copy either way.)
3. **Keep `data` as the original's name, or rename it to `original_specs`?**
4. **Owner rule for withdrawing a forwarded quote:** the proposal in section 9, or let any
   member do it?

## 13. What was built, and where it differs from the first proposal

New endpoints (customer): `PATCH …/sections/:section/vendor-specs` and
`PATCH …/boards/:boardIndex/sections/:section/vendor-specs`.

Changed endpoints: the two plain section `PATCH` routes (409 `BOXBUILD_SECTION_FROZEN` after
submission); `GET …/reviews` (now returns the originals in `sections`, each vendor's `spec`,
`reviewedVersion`, `sectionChangedSinceReview` and a per-vendor `reopenedSections`); vendor
`GET …/review` (the vendor's effective spec, `hasOwnCopy`, `originalVersion`, `originalData`); the
six vendor verdict writes (each stamps `reviewed_version` in the same statement); the vendor file
download (searches the vendor's own spec); and the vendor forward (409 `BOXBUILD_REVIEW_STALE`).

Deviations from the first proposal:

- **One vendor per save**, not a list.
- **No separate `GET` for a vendor's spec.** `GET …/reviews` carries every vendor's copy, so the
  customer's editor pre-fills from `vendors[].sections[].spec.data`, falling back to the matching
  original in `sections[]`.
- **`GET …/sections` is unchanged.** The summary of which vendors have a copy lives in `/reviews`.
- **Copies are never deleted** (see section 11), so the save response has no `hasOwnCopy`.
- **The stale-verdict check on forward runs inside the forward's transaction**, under the quote
  sheet lock, so it cannot be raced by a customer saving a copy.
- **The commercial lock now lives in the repository transaction** of the vendor-copy save, under
  `lockProjectCommercials`, instead of a check made before the write. `createBoxBuildService` no
  longer takes the reviews, quotes and PO/PI repositories.

## 14. Plan once the decisions are made (historical)

1. Schema: the new table and the new `reviewed_version` column, then generate migrations
   with `npm run db:generate -- --name <descriptive-name>` and a backfill migration for
   existing verdicts.
2. Repositories: the effective-spec read, the vendor-copy write, the version stamp on every
   verdict write, and the single-vendor quote withdrawal.
3. Service: the new save, freezing the original after submission, and the owner rule.
4. Controller, routes, DTOs, Zod schemas and Swagger for both new paths and the new review
   fields.
5. Check: `npm run typecheck`. The repo has no automated tests, so the manual cases in
   section 10 should be run against a real database.
