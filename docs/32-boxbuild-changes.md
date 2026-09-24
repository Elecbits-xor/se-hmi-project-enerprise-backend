# Box build changes

A running log of the box build fixes on `fix/box-build`: what each one changed, why, and how
it was checked. Newest entries go at the end. Open questions that are not yet decided live in
[`33-boxbuild-review-open-questions.md`](./33-boxbuild-review-open-questions.md).

| # | Change | Commits | Schema change |
| --- | --- | --- | --- |
| 1 | Lock sections once a quote is accepted or a PO/PI is active | `59eada7` | No |
| 2 | Give each vendor its own spec copy, and version every verdict | `3eab45e`, `cdc10e6` | Yes — migrations `0090`, `0091` |
| 3 | Refuse quoting and PO/PI until the vendor has approved every section | `c81a8c2` | No |
| 4 | The section detail follows the committed vendor's spec | this change | No |

---

## 1. Lock sections once a quote is accepted or a PO/PI is active

**Status:** implemented — commit `59eada7`. **Superseded in part by change 2:** the
`assertSectionWritable` reopen branch and `assertNoCommercialLock` described below no longer
exist. After submission a section can no longer be saved directly at all, and the same two
commercial checks now run inside the vendor-copy save's transaction instead. The reasoning
below still holds; only where the check lives has moved.
**Scope:** `assertSectionWritable` only. No schema change, no migration, no new queries.

### The problem

After requirements are submitted a box build section is locked, with one deliberate
exception: a vendor who asks for changes (or rejects) reopens that section so the
customer can comply.

`assertSectionWritable` (`src/features/boxbuild/boxbuild.service.ts`) enforced that with
exactly two checks — the project's `phase`, and whether any vendor left a review at
`changes_requested` / `rejected`:

```ts
if (project.phase !== 'REQUIREMENTS_SUBMITTED') return;

const existing = await repo.findSection(project.orgId, project.id, section, boardIndex);
if (existing) {
  const askedBy = await reviews.findReopeningVendorIds(existing.id);
  if (askedBy.length > 0) return;          // reopened -> allowed
}

throw createError(409, '...', { code: 'BOXBUILD_SECTION_LOCKED' });
```

Neither check knows anything about commercial state. Accepting a quote
(`setAcceptedQuoteForCustomer`, `boxbuild.quotes.service.ts`) writes only
`boxbuild_quotes.accepted_org_selection_id` — it never touches `project.phase`, a section
row, or a review row.

**Consequence:** one vendor sitting on an unresolved `changes_requested` kept its section
writable indefinitely — including after a *different* vendor's quote had been accepted, and
through the PO→PI window. The agreement then described a spec that no longer existed, with
nothing recording the drift.

Reachable today, not theoretical: box build PO/PI shipped in commit `16d8581`
(`po-pi.quote-source.ts` now resolves the `boxbuild:` kind). That also made the comment in
`boxbuild.quotes.service.ts` claiming "a box build PO/PI cannot be raised yet" false.

#### Why only this one function

`saveSection` is the sole caller of `assertSectionWritable`, and the only write path that
survives submission. The other two section writers — `replaceFirmwareBoards` and
`submitRequirements` — both call `assertOpen`, which hard-refuses anything at
`REQUIREMENTS_SUBMITTED`, and a quote can only be accepted after submission. So no other
path needed the guard.

---

### The fix

A new guard in the same file, called from `assertSectionWritable`:

```ts
const assertNoCommercialLock = async (project: BoxBuildProjectRow): Promise<void> => {
  const [sheet, agreement] = await Promise.all([
    quotes.findSheet(project.orgId, project.id),
    poPi.findActiveByProject(project.id),
  ]);

  if (agreement) {
    throw createError(
      409,
      'A PO/PI is in progress for this project; the requirements it was raised against can no longer be changed',
      { code: 'PO_PI_ACTIVE' },
    );
  }
  if (sheet?.acceptedOrgSelectionId) {
    throw createError(
      409,
      'You have accepted a quote for this project; clear the acceptance before changing the requirements it was priced against',
      { code: 'BOXBUILD_QUOTE_ACCEPTED_LOCKED' },
    );
  }
};
```

Wired in after the phase early-return, before the reopen check:

```ts
if (project.phase !== 'REQUIREMENTS_SUBMITTED') return;

// Before the reopen check below, never after: money outranks a request for changes.
await assertNoCommercialLock(project);
```

#### Decisions and why

| Decision | Choice | Reasoning |
| --- | --- | --- |
| Check order vs. reopen | Before it | Outranking the reopen escape hatch **is** the fix. |
| Check order vs. phase | After it | `accepted ⇒ submitted` is an invariant (a quote sheet exists only once a vendor offers, which needs the RFQ, which needs submission; `phase` never reverts). On draft saves — the hot path — these two reads could only ever return nothing. |
| Precedence when both apply | `PO_PI_ACTIVE` | It is the state with no escape. Telling a customer under a live PO to "clear your acceptance" is advice the accept endpoint itself refuses. |
| Error codes | Reused existing | `BOXBUILD_QUOTE_ACCEPTED_LOCKED` and `PO_PI_ACTIVE` already mean "this project's commercials are locked"; `PO_PI_ACTIVE` is shared with assembly and fab. No new vocabulary for the frontend. |
| Both checks, despite implication | Kept both | An active PO/PI implies an accepted quote *only* because the accept endpoint refuses to clear under one — an application rule in another file, not a DB constraint. |
| Logger dep | None added | `errorHandler` already emits `log.warn({ err, statusCode, code, reqId }, 'request rejected')` for every 4xx, including the code. |
| Reads used | `findSheet`, `findActiveByProject` | Both already existed. `findSheet` is single-table, two columns, `limit 1` — cheaper than `findAcceptedOffer`'s three-table join. |

#### Escape hatches, by design

- **Accepted quote, no PO/PI:** the customer clears the acceptance
  (`selectionId: null`), edits, re-accepts. The error message names this path because
  nothing on the section editor points at the compare screen.
- **Active PO/PI:** deliberately **no** escape. A PO is a signed commitment to a spec;
  the resolution is out-of-band (reject the PO, which is terminal, or amend commercially).

---

### Files changed

| File | Change |
| --- | --- |
| `src/features/boxbuild/boxbuild.service.ts` | Two narrowed deps (`Pick<BoxBuildQuotesRepository,'findSheet'>`, `Pick<PoPiRepository,'findActiveByProject'>`); new `assertNoCommercialLock`; call + doc paragraph in `assertSectionWritable`. |
| `src/features/boxbuild/boxbuild.controller.ts` | Wired both repositories into the request-path composition root. |
| `src/features/projects/projects.detail.ts` | Same wiring for the **second** composition root (platform detail read). Easy to miss — omitting it is a build break. |
| `src/features/boxbuild/boxbuild.docs.ts` | `SECTION_LOCK_NOTE` documents both locks and warns `reopenedSections` reflects vendor verdicts only; both PATCH routes' 409s list the new codes. |
| `src/features/boxbuild/boxbuild.quotes.service.ts` | Replaced the now-false "a box build PO/PI cannot be raised yet" comment. |

### Verification

- `npm run typecheck` — **PASS** (after `npm install`; `node-cron` arrived via `package.json`
  in the upstream pull but was not installed locally).
- `npm run format` / lint-staged — **PASS**.
- Tests — **none exist** in this repo (no `*.test.ts`, no `test` script).
- Runtime E2E — **not run**. The four cases to exercise against a live DB:
  1. draft save, nothing accepted → **200**, and the two new reads do *not* fire
  2. submitted + vendor `changes_requested`, nothing accepted → **200**, unchanged
  3. same + quote accepted → **409 `BOXBUILD_QUOTE_ACCEPTED_LOCKED`**; clear the accept → **200**
  4. same + PO issued → **409 `PO_PI_ACTIVE`**, and the accept-clear escape also refused

### Known follow-up (not bundled)

`reopenedSections` (`boxbuild.reviews.service.ts`) is derived from vendor verdicts alone, so
the editor can now render a section as editable and then take a 409. The clean fix is a
project-level `commercialLock: 'quote_accepted' | 'po_pi_active' | null` on the reviews
payload, letting the UI grey the section out with the right reason up front — a schema +
docs change to a different endpoint, belonging in its own diff. The Swagger note added here
warns clients meanwhile.

---

## 2. Give each vendor its own spec copy, and version every verdict

**Status:** implemented — commits `3eab45e` (feature) and `cdc10e6` (fix to the in-transaction
reads). **Superseded in part by change 3:** the stale-verdict gate on forwarding
(`assertReviewsCurrent` / `countStaleVerdicts` / `BOXBUILD_REVIEW_STALE`) described below is gone —
"approved at the current version" is strictly stronger, so it now refuses with
`REQUIREMENTS_NOT_APPROVED` instead. Version stamping itself is unchanged and still does the work.
**Schema change:** yes — migrations `0090` (new table and column) and `0091` (backfill). On `main`
these landed renumbered as `0103`/`0104`. Apply with `npm run db:migrate`.
**Full design write-up, in plain words:**
[`34-boxbuild-per-vendor-spec-copies.md`](./34-boxbuild-per-vendor-spec-copies.md).

### The problem

After submission each section was ONE shared row. When one vendor asked for a change and the
customer re-saved, that edit rewrote the spec every other vendor had already approved and
priced:

- Vendor A's `approved` verdict stayed `approved`, pointing at a spec that had changed.
- Vendor A's forwarded quote stayed live, priced against the old spec, and could be accepted.
- `boxbuild_section_reviews` had no version column, so nothing could even tell a verdict was
  out of date. `boxbuild_sections.version` was bumped on every save but never read back.

Change 1 covered only the accepted-quote and PO/PI cases. Everything before acceptance was
still open.

### The fix

**The submitted section becomes the frozen original, and a vendor gets its own copy only when
the customer answers that vendor's change request.** A vendor with no copy reads the original.

- The two plain section `PATCH` routes refuse every save after submission with 409
  `BOXBUILD_SECTION_FROZEN`. Before submission they behave exactly as before.
- Two new customer routes save one vendor's copy:
  `PATCH …/sections/:section/vendor-specs` and
  `PATCH …/boards/:boardIndex/sections/:section/vendor-specs`, body
  `{ vendorOrgId, data }`.
- Every verdict is stamped with `reviewed_version`, the version of that vendor's effective
  spec it was given against. A verdict whose stamp differs from the current version is out of
  date, reported as `sectionChangedSinceReview`.
- A vendor cannot forward a quote while any of its verdicts is out of date.

### Schema

| Object | Change |
| --- | --- |
| `boxbuild_section_vendor_specs` | **New table.** One row per `(vendor_org_id, section_id)`, created only when the customer answers that vendor. Holds `data`, `handled_by`, `version`. Composite FKs to `boxbuild_projects` and `rfq_recipients`, both cascading. |
| `boxbuild_section_reviews.reviewed_version` | **New nullable column.** Backfilled by `0091` to each section's current version, so no existing verdict reads as stale on the day it ships. |
| `boxbuild_sections` | No column change. `data` and `version` now mean "the original" and are frozen after submission. |

### Endpoint changes

| Endpoint | Change |
| --- | --- |
| Customer `PATCH …/sections/:section` and board twin | After submission: 409 `BOXBUILD_SECTION_FROZEN`. |
| Customer `PATCH …/sections/:section/vendor-specs` and board twin | **New.** Saves one vendor's copy. |
| Customer `GET …/reviews` | Adds the originals (`sections`), each vendor's `spec` (`data` null when it reads the original), `reviewedVersion`, `sectionChangedSinceReview`, and a per-vendor `reopenedSections`. The top-level `reopenedSections` stays for one release. |
| Vendor `GET …/review` | `data` and `version` are the vendor's effective spec; adds `hasOwnCopy`, `originalVersion`, `originalData`. |
| Vendor approve, reject, request-changes, reset, approve-all, send-all-back | Each stamps `reviewed_version` in the same statement as the verdict. |
| Vendor `GET …/files/:documentId` | Searches the vendor's own spec, so a file only in another vendor's copy is a 404. |
| Vendor `PUT …/quotes/selection` (forward) | 409 `BOXBUILD_REVIEW_STALE` while a verdict is out of date. |
| Submit, `GET project`, customer accept | Swagger text only. |

### What one vendor-copy save does, in one transaction

1. Takes `lockProjectCommercials`, the lock accept and PO issue already take.
2. Refuses on a live PO/PI (`PO_PI_ACTIVE`) or an accepted quote
   (`BOXBUILD_QUOTE_ACCEPTED_LOCKED`), read on the transaction.
3. Refuses unless that vendor's verdict is `changes_requested` or `rejected`
   (`BOXBUILD_VENDOR_NOT_ASKING`).
4. Withdraws only that vendor's forwarded quote and sets its RFQ status back to `pending`.
   A non-owner is refused here (`BOXBUILD_FORWARD_LOCKED`).
5. Upserts the copy at the next version.
6. Self-shares any attached files onto the project. Never writes `bom_sets`.

### Decisions and why

| Decision | Choice | Reasoning |
| --- | --- | --- |
| Where the vendor spec lives | Its own table, not a column on the review row | A review is a verdict and a copy is a spec; they are written by different people for different reasons. |
| Copy on submit? | No — a missing row means "same as the original" | Nothing to copy at submit, no backfill for a vendor added late, and a row exists only where a spec differs. Matches how a missing review row already means `pending_review`. |
| One vendor per save | `vendorOrgId`, a single uuid | Each copy has its own version, and one vendor's failure must not roll back another's. |
| Delete a copy that equals the original? | Never | Versions must only rise. Deleting and re-creating would restart the count, and a verdict stamped at the old number would read as current against different content. |
| Stale comparison | `IS DISTINCT FROM`, not `<` | A NULL stamp reads as stale, and no path can hide a change by going back down. |
| Stamping the version | Subquery in the same statement | A version read first and passed in could be stale by the time it is written. |
| Stale check on forward | Inside the forward's transaction, under the sheet lock | The vendor-copy save takes the same lock, so the check cannot be raced. |
| Who may withdraw a forward | Owner only | Withdrawing throws away work the vendor already sent; the same rule already gates accepting a quote. |
| Commercial checks | Moved into the repository transaction | Change 1 checked before the write, which an accept landing in between could slip past. `createBoxBuildService` no longer takes the reviews, quotes and PO/PI repositories. |

### Files changed

| Area | Files |
| --- | --- |
| Schema and migrations | `src/db/schema/boxbuild.ts`, `migrations/0090_…`, `migrations/0091_…`, `migrations/meta/*` |
| Repositories | `boxbuild.repository.ts` (effective reads, `saveVendorSpecs`), `boxbuild.reviews.repository.ts` (stamping, `countStaleVerdicts`), `boxbuild.quotes.repository.ts` (`withdrawForwardTx`, forward rule), `boxbuild.files.repository.ts` |
| Services | `boxbuild.service.ts` (`saveVendorSpec`, frozen guard), `boxbuild.reviews.service.ts`, `boxbuild.quotes.service.ts`, `boxbuild.files.service.ts` |
| HTTP | `boxbuild.controller.ts`, `boxbuild.routes.ts`, `src/features/projects/projects.detail.ts` (second composition root) |
| Contracts | `boxbuild.schema.ts`, `boxbuild.reviews.schema.ts`, `boxbuild.dto.ts`, `boxbuild.reviews.dto.ts` |
| Swagger | `boxbuild.docs.ts`, `boxbuild.reviews.docs.ts`, `boxbuild.quotes.docs.ts`, `boxbuild.files.docs.ts` |

### Verification

- `npm run typecheck` — **PASS**, also run by the pre-commit hook.
- `npm run format` / lint-staged — **PASS**.
- OpenAPI document — **PASS**: both new paths and the `BoxBuildVendorSpecSave`,
  `BoxBuildVendorSpecSaveResult` and `BoxBuildVendorSpecView` components are generated.
- Migrations — **PASS**: all 92 applied to a throwaway Postgres 18. `pgvector` was not installed
  there, so `vector` columns were stubbed as `text` for that run only.
- Repository-level scenario against that database — **PASS, 22 of 22**: stamping (single and
  bulk), stale counting, effective reads, withdraw and the owner rule, rollback on a refused
  save, the forward-time check, and the vendor-aware file lookup.
- HTTP and service layers through a running server — **not run**. No test harness exists.

### Known follow-ups (not bundled)

- **Frontend must ship with this.** Post-submission edits move to the new routes, `/reviews`
  gains fields and gets larger, and `reopenedSections` becomes per vendor.
- **`commercialLock` on `/reviews`** is still not added (the follow-up from change 1), so a live
  PO/PI is only discoverable from a 409.
- **A vendor sitting on `changes_requested` at the current version can still forward.** Only
  out-of-date verdicts block it; blocking this too is a product call.
- **No record of which spec versions a quote was accepted against.** Accept, PO and checkout
  read the accepted vendor's effective spec, but nothing snapshots the versions.

---

## 3. Refuse quoting and PO/PI until the vendor has approved every section

**Status:** implemented on `harden/box-build`. **Schema change:** none.

### The problem

A box build vendor could forward a priced quote, accept a PO and issue a PI with sections still
`pending_review`, `changes_requested` or `rejected`. Forwarding checked only that all eight pricing
categories were saved (`assertForwardable`) and that no verdict was *stale*
(`assertReviewsCurrent`); neither asked whether the vendor had approved anything. So a quote could
reach the customer's compare list against a spec its vendor never signed off, and the PO→PI
handshake could complete on top of it.

### The rule

A vendor may not send a quote or commit to a PO/PI until it has **approved every section of the
project, against the spec version it is currently looking at**. Anything else — no verdict yet,
`changes_requested`, `rejected`, or an `approved` stamped against a version the customer has since
moved past — counts as unapproved. Refusal is
`409 { code: "REQUIREMENTS_NOT_APPROVED", details.unapproved: [{ section, boardIndex, status }] }`.

### Where it is enforced — 5 endpoints

| Endpoint | Note |
| --- | --- |
| `POST …/boxbuild/projects/{id}/quotes` | create offer |
| `PUT …/boxbuild/projects/{id}/quotes/selection` | **forward branch only** |
| `GET /vendor/orgs/{orgId}/po/projects/{id}` | agreement detail |
| `POST …/po/projects/{id}/po-response` | **`accept` only** |
| `POST …/po/projects/{id}/pi` | issue PI |

### What is deliberately NOT gated, and why

- **Withdraw** (`…/quotes/selection` with `offerId: null`) and **`po-response: reject`.** Both
  *reduce* commitment and are the only escape routes either side has. Gating withdraw would strand
  an un-approved quote where the customer can still accept it, and freeze the offer besides — a
  forwarded offer is locked against edits until it is withdrawn. Gating reject would leave a
  non-terminal agreement neither party can clear: the customer cannot then raise another PO, switch
  the accepted quote, edit sections or check out.
- **Every review API.** They are the mechanism by which the precondition becomes true. A vendor
  starts at zero approvals (a missing row IS `pending_review`), so gating `approve` on "all
  approved" would refuse the first approval and make the state permanently unreachable.
- **Drafting and reads** (`GET …/quotes`, `PATCH …/quotes/{offerId}`, `PUT …/lines/{kind}`,
  `GET /vendor/orgs/{orgId}/po`). Nothing a vendor drafts reaches the customer until it forwards —
  the compare list inner-joins the forwarded selection — so gating them protects nothing.

### How it is built

- **One read**, `listUnapprovedSections` (`boxbuild.reviews.repository.ts`): sections LEFT JOIN this
  vendor's spec copy LEFT JOIN its verdict, keeping rows with no verdict, a non-`approved` verdict,
  or `reviewed_version IS DISTINCT FROM coalesce(copy.version, original.version)`.
- **`countStaleVerdicts` and `BOXBUILD_REVIEW_STALE` are deleted.** "Approved at the current
  version" is strictly stronger than "not stale", so the old rule became unreachable.
- **Two choke points, not five copies of the check.** The forward is gated inside
  `setForwardedOffer`'s transaction under the quote-sheet lock (where the stale check used to sit),
  so any future caller inherits it. The three PO/PI endpoints go through a new optional
  `assertVendorMayCommit` on `AcceptedQuoteResolver` (`po-pi.quote-source.ts`) — box build
  implements it, every other kind omits it, so other kinds are unchanged by construction and
  `po-pi.service.ts` keeps its "no per-kind branching" rule.

### Verification

- `npm run typecheck`, `npm run format` — **PASS**. `/docs.json` carries the new 409 on all five.
- 12-check scenario against a throwaway Postgres — **PASS**: the three unapproved shapes, the
  create-offer and forward refusals, withdraw still allowed, a stale approval counting as
  unapproved, the PO/PI hook refusing then passing, and the other three kinds exposing no hook.
- Runtime E2E against a real environment — **not run**.

### Known gap (not closed here)

A quote forwarded while fully approved stays live if the vendor afterwards resets a section or
requests changes; the gate blocks only the *next* forward. Closing it means auto-withdrawing on
un-approval, or refusing un-approval while forwarded.

---

## 4. The section detail follows the committed vendor's spec

**Status:** implemented on `fix/box-build-section-spec-of-record`. **Schema change:** none.

### The problem

Once a vendor accepts the PO, the project is built to **that vendor's** spec — its own copy of any
section the customer changed in answer to one of its change requests, the original everywhere else.
That is what was priced and what the PO was raised against.

But `getSection` read `repo.findSection`, which always returns the original. So after the
commitment the customer's own section screen showed a spec nobody was building, while the vendor's
review screen (on `listEffectiveSections`) showed the real one. The two disagreed exactly where it
mattered most.

### The rule

`GET …/projects/{projectId}/sections/{section}` and its per-board twin now return the **committed
vendor's** effective spec once that vendor has **accepted the PO** — agreement status
`po_accepted`, `pi_issued` or `pi_accepted`.

- **Not** `po_issued`: until the vendor answers, the customer is looking at a proposal it may
  reject, so the original is still the honest answer.
- **Not** the terminal statuses: `findActiveByProject` already excludes them, so a rejected or
  cancelled agreement puts the read back on the original by itself.

The response says which it got, rather than swapping silently:

| Field | Meaning |
| --- | --- |
| `specSource` | `original` or `vendor_copy` |
| `specVendorOrgId` | the vendor whose copy it is; null when `original` |
| `version` | the EFFECTIVE version — the copy's when one is in play |

### Why it is safe

Once a quote is accepted, `saveVendorSpecs` refuses (`BOXBUILD_QUOTE_ACCEPTED_LOCKED`), so the
copies are frozen: what the read switches to cannot move underneath it. And a section the committed
vendor never got a copy of resolves to the original, so those responses are byte-identical to before.

### How it is built

- `findEffectiveSection` (`boxbuild.repository.ts`) — the single-section twin of
  `listEffectiveSections`, sharing the same `toEffectiveRow` overlay so the list and the detail
  cannot disagree about what a vendor sees.
- `committedVendorOrgId` (`boxbuild.service.ts`) — one narrowed dep,
  `Pick<PoPiRepository, 'findActiveByProject'>`, the pattern change 1 used. Short-circuits on
  `phase !== 'REQUIREMENTS_SUBMITTED'`: an agreement needs an accepted quote, which needs a forward,
  which needs the RFQ, so a draft project never pays for the read.
- `boxbuildSectionDetailSchema` — its own type rather than fields on `boxbuildSectionSchema`, which
  is also the save response, the section list and (via `.omit().extend()`) the vendor's review
  payload, where `hasOwnCopy` / `originalVersion` already answer this.

### Verification

- `npm run typecheck`, `npm run format` — **PASS**. `/docs.json` shows `BoxBuildSectionDetail` on
  both GETs, composed as `allOf` over `BoxBuildSection`.
- 6-check scenario against a throwaway Postgres — **PASS**: no agreement, `po_issued`, all three
  committed statuses, a section with no copy, all three terminal statuses, and a draft project
  firing **zero** PO/PI reads.
- Runtime E2E against a real environment — **not run**.

### Known gap (not closed here)

`GET …/sections` (the list) and `bomSets` on `GET /projects/{id}` still show the **originals**, so
the list and the detail disagree for a committed project. Deliberate scope choice; worth a
follow-up.
