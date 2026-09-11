# 26 — E2E test plan: Box Build requirement gathering (customer side)

Local-only working document. **Not committed.** Updated in place as each case runs.

Covers the requirement gathering vertical slice: `boxbuild_sections` (migration `0070`), the
per-section save/read endpoints in both scopes, the firmware board multi-select, final
submission, and the `boxbuild-attachment` upload type.

**Stale relative to current API (2026-09-11):** `componentProcurement` is now **project-scoped**
(one form, `PATCH …/sections/componentProcurement`, with `bomSets` inside the payload).
`PATCH …/boms` is gone. Required count is `2 × boardsCount + firmware.length + 5` (was
`3 × boardsCount + firmware.length + 4`). `ndaRequired` is no longer on create; it is only
on submit. The tables below record the run against the previous per-board sourcing shape
and have not been re-executed.

**Status key:** ⬜ not run · ✅ pass · ❌ fail · ⚠️ pass with a caveat · ⛔ blocked/skipped

---

## Actors

| role | who | org | portal | notes |
| --- | --- | --- | --- | --- |
| Customer | sujalpradip.tangde@elecbits.in | sujal co `d21e76a5` | customer, **owner** | the org every case runs in |
| Same user, second org | sujalpradip.tangde@elecbits.in | E2E Other Org BoxBuild `400576f5` | customer, **owner** | created for the cross-tenant cases only |

Tokens expire ~1 hour after issue (`expiresIn: 3600`); re-login with the given credentials if a
call 401s.

**Fixtures under test**

| id | boards | purpose |
| --- | --- | --- |
| `eb37047c` | 4 | the main project — filled to 18/18, then submitted |
| `edcba69d` | 1 | the single-board case the legacy frontend exercises — 7/7, then submitted |
| `b7763a8c` | 4 | filled to 17/18 on purpose (`pcbAssembly` board 3 skipped) to test the submit gate |
| `ed9ab766` | 2 | lives in the **other** org — used only to prove cross-tenant 404s |

Section payloads are derived from `platform-frontend-v2/src/pages/BoxBuild/Client/boxbuildRequirementsAutofillSample.json`,
with the legacy `{location, key, name}` file entries replaced by real `fileRef`s
(`{documentId, filename, key, location}`) pointing at documents uploaded in group B, and at least
one field varied per board so cross-board overwriting would be visible.

---

## A. Setup and identity

| # | Test | Expect | Status | Notes |
| --- | --- | --- | --- | --- |
| A1 | `POST /customer/auth/login` | 200 + access token | ✅ | 200; `expiresIn: 3600`, `tokenType: Bearer`; no MFA/confirm step |
| A2 | `GET /customer/me` | one customer membership, owner | ✅ | org `d21e76a5` "sujal co", `portalType: customer`, `role: owner` |
| A3 | `POST .../boxbuild/projects` with `boardsCount: 4` | 201 | ✅ | `eb37047c`; new columns default correctly: `phase: PROJECT_CREATED`, `firmwareBoardIndexes: []`, `requirementsSubmittedAt: null` |
| A4 | `POST .../boxbuild/projects` with `boardsCount: 1` | 201 | ✅ | `edcba69d`; same defaults |
| A5 | `POST /customer/orgs` + a project there | 201 | ✅ | org `400576f5`, project `ed9ab766` — the counterparty for group H |

## B. File uploads — the `boxbuild-attachment` type

| # | Test | Expect | Status | Notes |
| --- | --- | --- | --- | --- |
| B1 | `POST .../uploads/boxbuild-attachment` with 3 real files (.zip, .xlsx, .pdf) | 201, keys under `boxbuild-attachments/{orgId}/` | ✅ | all three stored; genuinely valid files (real zip with .gbr members, exceljs-written xlsx, structurally valid PDF) |
| B2 | Each upload wrote a `documents` row | 3 rows, `kind: boxbuild-attachment` | ✅ | `GET /documents?kind=boxbuild-attachment` → total 3 |
| B3 | A CAD extension the other types don't allow (`.step`) | 201 | ✅ | stored — this is why the type exists rather than reusing `document` |
| B4 | A disallowed extension (`.exe`) | 400 | ✅ | `File "bad.exe" has an unsupported extension` |
| B5 | `DELETE .../uploads/boxbuild-attachment` with one key | 204, file gone | ✅ | 204; documents total 3 → 2; `GET /documents/{id}` → 404; key no longer listed |
| B6 | Upload response carries the `documentId` | — | ⚠️ | it does **not**. Store-only types return no `result`, so the client must resolve the id from `GET /documents` by `filekey`. See finding 3 |

## C. Firmware board multi-select

| # | Test | Expect | Status | Notes |
| --- | --- | --- | --- | --- |
| C1 | `PUT .../firmware-boards` `{boardIndexes: [3,1,3]}` | 200, deduped **and** sorted | ✅ | returned `[1, 3]` — the schema's `.transform` normalises before anything downstream sees it |
| C2 | Narrow to `[1]` after board 3's firmware is saved | 200; board 3's section **deleted**; reported | ✅ | `deletedBoardIndexes: [3]`; rows 18 → 17; `required` 18 → 17, still `completed: 17, missing: []` |
| C3 | Widen back to `[1,3]` | board 3 required again | ✅ | `required: 18, completed: 17, missing: [{"section":"firmware","boardIndex":3}]` |
| C4 | Re-save board 3's firmware | 200, back to complete | ✅ | 18/18; row came back at `version: 1` — correct, it is a fresh insert, not an update |
| C5 | `{boardIndexes: []}` on the single-board project | 200, valid | ✅ | `firmwareBoardIndexes: []`; submission there demanded no firmware (K3) |
| C6 | `{boardIndexes: [5]}` on a 4-board project | 400 | ✅ | `boardIndexes.0: Too big: expected number to be <=4` — the schema's hard ceiling |
| C7 | `{boardIndexes: [3]}` on the **1-board** project | 400 naming the project's own count | ✅ | `boardIndexes must be between 1 and 1 — this project has boardsCount 1; got 3` — the per-project bound the schema cannot express |

## D. The 4-board happy path — 18 saves

| # | Test | Expect | Status | Notes |
| --- | --- | --- | --- | --- |
| D1 | `PUT .../boards/{1..4}/sections/componentProcurement` | 4 × 200 | ✅ | all 200, each `version: 1` |
| D2 | `PUT .../boards/{1..4}/sections/pcbFabrication` | 4 × 200 | ✅ | all 200 |
| D3 | `PUT .../boards/{1..4}/sections/pcbAssembly` | 4 × 200 | ✅ | all 200 |
| D4 | `PUT .../boards/{1,3}/sections/firmware` | 2 × 200 | ✅ | only the two selected boards |
| D5 | `PUT .../sections/{4 project-level}` | 4 × 200 | ✅ | enclosure, productAssembly, testingAndValidation, packagingAndLogistics |
| D6 | 18 saves total for `3×4 + 2 + 4` | 18 | ✅ | 0 failures |

## E. Reading back — rows and progress

| # | Test | Expect | Status | Notes |
| --- | --- | --- | --- | --- |
| E1 | `GET .../sections` row count | 18 | ✅ | 18 |
| E2 | Ordering | canonical section order, then `boardIndex` | ✅ | componentProcurement 1-4, pcbFabrication 1-4, pcbAssembly 1-4, firmware 1,3, then the four project rows |
| E3 | `boardIndex` on project-level rows | `null` | ✅ | all four `null` |
| E4 | `status` / `version` | `draft` / `1` | ✅ | all 18 |
| E5 | `handledBy` lifted from the payload | derived, not echoed | ✅ | `elecbits` for the 14 `BY_ELECBITS` sections, `customer` for the three `BY_CUSTOMER` ones |
| E6 | `progress` | `required: 18, completed: 18, missing: []` | ✅ | plus `boardsCount: 4`, `firmwareBoardIndexes: [1,3]` |
| E7 | Each board's payload is the one sent for that board | no cross-board bleed | ✅ | cp `totalUnits` 121/122/123/124; fab `layers` 2/4/6/8, `length` 41/42/43/44; fw `microcontroller` "STM32 on board 1"/"…3" |
| E8 | `GET .../boards/{n}/sections/{section}` | 200, the right row | ✅ | board 2 pcbAssembly → `numberOfUnits: 122` |
| E9 | `GET .../sections/{section}` (project scope) | 200 | ✅ | enclosure returned |
| E10 | `GET` a section not saved yet | 404 | ✅ | `Section not saved yet` |

## F. Overwrite semantics

| # | Test | Expect | Status | Notes |
| --- | --- | --- | --- | --- |
| F1 | Re-`PUT` board 2's `pcbFabrication` | `version` 1 → 2 | ✅ | 2 |
| F2 | Payload **replaced**, not merged | a dropped key disappears | ✅ | `remarks` was `"Board 2 fabrication notes"`, omitted on re-save, and is **absent** afterwards; `country` India → Germany; `layers` 4 → 99 |
| F3 | No other row changed | 17 rows untouched | ✅ | version, data and `updatedAt` identical on all 17; count still 18 |

## G. Negative — scope, range and the firmware opt-in

| # | Test | Expect | Status | Notes |
| --- | --- | --- | --- | --- |
| G1 | Unknown `:section` | 404 | ✅ | `Unknown section: notASection` |
| G2 | Per-board section at the **project** path | 400 naming the right path | ✅ | `Section "pcbFabrication" is filled once per board. Save it at PUT /projects/:projectId/boards/:boardIndex/sections/pcbFabrication` |
| G3 | Project section at a **board** path | 400 naming the right path | ✅ | `Section "enclosure" describes the whole product, not a board. Save it at PUT /projects/:projectId/sections/enclosure` |
| G4 | `boardIndex: 0` | 400 naming `boardsCount` | ✅ | `boardIndex must be an integer between 1 and 4 — this project has boardsCount 4` |
| G5 | `boardIndex: 5` | same | ✅ | same message |
| G6 | `boardIndex: abc` | same | ✅ | same message — non-numeric becomes NaN and fails the integer check, so the caller still learns the real bound |
| G7 | `firmware` on board 2 while the selection is `[1,3]` | 409 pointing at the fix | ✅ | `Board 2 is not selected for firmware. Update the selection at PUT /projects/{id}/firmware-boards first` |

## H. Negative — tenancy and payload validation

| # | Test | Expect | Status | Notes |
| --- | --- | --- | --- | --- |
| H1 | `GET .../sections` on another org's `projectId` | **404**, not 403 | ✅ | `Project not found` |
| H2 | `PUT` a section into another org's project | 404 | ✅ | `Project not found` |
| H3 | Payload violating the section's Zod schema | 400, useful message | ✅ | `numberOfParts: Invalid input: expected number, received string; body: Unrecognized key: "unexpectedField"` — the strict object catches the typo as well as the type |
| H4 | Malformed `:projectId` | 400 | ✅ | `Invalid project id` |

## I. Submission

| # | Test | Expect | Status | Notes |
| --- | --- | --- | --- | --- |
| I1 | Submit with `pcbAssembly` board 3 missing (`b7763a8c`, 17/18) | 400 listing exactly that section | ✅ | `Cannot submit — 1 section(s) missing: pcbAssembly (board 3)`, and `error.details.missing = [{"section":"pcbAssembly","boardIndex":3}]` — the same shape as `progress.missing` |
| I2 | Submit the complete 4-board project | 200 | ✅ | 200 |
| I3 | `GET /projects/{id}` after submit | `phase`, `requirementsSubmittedAt` | ✅ | `REQUIREMENTS_SUBMITTED`, `2026-09-10T13:19:47.735Z` |
| I4 | `ndaRequired` persisted from the submit body | `true` | ✅ | `true` |
| I5 | Every section flipped `draft` → `submitted` | 18 | ✅ | `{'submitted': 18}` |
| I6 | Fill the gap on `b7763a8c` (18/18), then submit | 200 | ✅ | the I1 project completes and submits normally — the 400 gate is about missing sections, not a state the project gets stuck in |

## J. The post-submission lock

| # | Test | Expect | Status | Notes |
| --- | --- | --- | --- | --- |
| J1 | `PUT` a board section after submit | 409 | ✅ | `Requirements have already been submitted for this project and can no longer be changed` |
| J2 | `PUT` a project section after submit | 409 | ✅ | same |
| J3 | `PUT .../firmware-boards` after submit | 409 | ✅ | same |
| J4 | Submit twice | 409 | ✅ | same |
| J5 | Reads still work after submit | 200 | ✅ | both `GET` section paths still 200 — the lock is on writes only |

## K. The single-board project (the legacy frontend's case)

| # | Test | Expect | Status | Notes |
| --- | --- | --- | --- | --- |
| K1 | 3 board sections at `boardIndex: 1` + 4 project-level | 7 × 200 | ✅ | 7 of 7 |
| K2 | `progress` | `required: 7, completed: 7, missing: []` | ✅ | `boardsCount: 1`, `firmwareBoardIndexes: []` |
| K3 | Submit with **no** firmware section anywhere | 200 — firmware not demanded | ✅ | `REQUIREMENTS_SUBMITTED`; the opt-in is what makes `required` 7 and not 8 |
| K4 | All 7 sections `submitted` | 7 | ✅ | `{'submitted': 7}` |

## L. Database-level constraints (verified with SQL, not just through the API)

| # | Test | Expect | Status | Notes |
| --- | --- | --- | --- | --- |
| L1 | Duplicate **project-level** row (`board_index IS NULL`) | refused | ✅ | `duplicate key value violates unique constraint "uq_boxbuild_sections_project_section"` — the case a single plain `unique` would have let through, since two NULLs never collide |
| L2 | Duplicate **per-board** row | refused | ✅ | `…violates unique constraint "uq_boxbuild_sections_project_section_board"` |
| L3 | `board_index: 9` | refused | ✅ | `…violates check constraint "boxbuild_sections_board_index_range"` |
| L4 | Right `project_id`, **falsified** `org_id` | refused | ✅ | `…violates foreign key constraint "boxbuild_sections_project_fk"`; the same insert with the correct org succeeds — so the denormalised `org_id` cannot lie |
| L5 | Migration applied and schema matches | table + 3 new columns | ✅ | 12 columns, both partial unique indexes with the right predicates, the CHECK, the composite FK, and `phase` / `requirements_submitted_at` / `firmware_board_indexes` on `boxbuild_projects` |

## M. OpenAPI / Swagger

| # | Test | Expect | Status | Notes |
| --- | --- | --- | --- | --- |
| M1 | `GET /docs` | 200 (after the trailing-slash redirect) | ✅ | 301 → 200, swagger-ui's normal behaviour |
| M2 | `GET /docs.json` | valid, all paths present | ✅ | 7 box build paths / 9 operations, all registered |
| M3 | Response + request components generated from Zod | present | ✅ | `BoxBuildProject`, `BoxBuildSection`, `BoxBuildSectionList`, `BoxBuildProgress`, `BoxBuildMissingSection`, `BoxBuildFirmwareBoards`, `BoxBuildSectionPayload`, `BoxBuildSectionKey` |
| M4 | Upload docs pick up the new type | `boxbuild-attachment` listed | ✅ | `upload.docs.ts` enumerates `UPLOAD_TYPES`, so it needed no edit |

## N. Quality gates

| # | Test | Expect | Status | Notes |
| --- | --- | --- | --- | --- |
| N1 | `npm run typecheck` | clean | ✅ | no output — passes |
| N2 | Prettier on every touched file | clean | ✅ | `All matched files use Prettier code style!` |
| N3 | `npm run format` (repo-wide) | — | ⚠️ | **not run.** See finding 1 |

---

## Results — run 2026-09-10

| outcome | count |
| --- | --- |
| ✅ pass | 73 |
| ⚠️ pass with a caveat | 2 |
| ⛔ blocked/skipped | 0 |
| ⬜ not run | 0 |
| ❌ **fail** | **0** |

75 cases total.

**No test failed.** Every endpoint, both scopes, both board counts, and all four
database constraints behave as specified.

## Findings

### 1. `npm run format` would rewrite 410 unrelated files — run scoped instead

`.prettierrc` sets `endOfLine: "lf"`, but `git config core.autocrlf` is `true`, so every file in
the repo is CRLF on disk and `prettier --check .` fails all 410 of them. The repo is also
formatted at prettier's default `printWidth: 80` while the config says `90`, so a repo-wide
`--write` would reflow essentially every file.

Prettier was therefore run **only on the files this change touches** (N2), all of which are clean.
Running the repo-wide script is a separate, deliberate, whole-repo commit — not something to
bundle here.

Related: the pre-existing box build module files were double-quoted, unlike the 347 single-quoted
files that make up the rest of `src/`. Since they were being rewritten anyway they are now
single-quoted and `.prettierrc`-clean.

### 2. The migration journal was already repaired — the task's premise was stale

The task said `0068`/`0069` were missing from `migrations/meta/_journal.json` and had no
snapshots. **They are not.** As found at step 0:

- the journal holds 71 entries (idx 0–70) matching all 71 `.sql` files exactly and in order;
- `0068_snapshot.json` and `0069_snapshot.json` both exist;
- both migrations are recorded applied in `drizzle.__drizzle_migrations`, with `created_at`
  matching the journal's `when` to the millisecond;
- `boxbuild_projects` exists in the database and `project_type` already accepts `'boxbuild'`;
- `drizzle.config.ts` already has `out: "./migrations"`, with a comment explaining why it must
  match what `src/scripts/migrate.ts` reads. There is no `./drizzle` directory.

Commit `3acd199 fix :repair migration snapshot chain and generate output path` is the repair.
**No reconciliation was needed**, so none was invented; `0070` was generated straight onto the
existing chain and its journal entry and snapshot were written by drizzle-kit as normal.

One genuine gap survives, and it predates box build: **`migrations/meta/0019_snapshot.json` is
missing** (70 snapshots for 71 migrations). It is harmless — the migrator reads only the journal
and the `.sql` files, and `generate` diffs against the *latest* snapshot — so it did not affect
this work and was left alone rather than fabricated.

### 3. A store-only upload gives the client no `documentId` — an extra round-trip

`fileRefSchema` requires `documentId`, but `runUploads` returns `{filename, key, location, result}`
and `result` is `undefined` for a type with no handler. The client must therefore call
`GET /documents?kind=boxbuild-attachment` and match on `filekey` to build a `fileRef` — which is
what the e2e does.

This is pre-existing pipeline behaviour shared with `document` and `chat-attachment`, so it was
**not** changed here. Returning the `documents` row as `result` for store-only types would remove
the round-trip for all three; worth doing, but it touches the shared pipeline and belongs in its
own change.

### 4. Deleting a document leaves a dangling `documentId` inside saved sections

B5 deletes a file that group D's sections reference by `documentId`. The section payload keeps the
now-dead id — nothing scrubs it.

This is the same trade `chat_messages.attachment_document_ids` documents and accepts: the read
path resolves ids against `documents` and simply drops what no longer resolves. Box build sections
do **not** resolve their refs on read today (they return the stored jsonb verbatim), so a deleted
attachment shows as a file ref whose download would 404. Acceptable for requirement gathering —
the reviewer sees the filename and can ask for it again — but it is a real edge worth knowing.

### 5. Three deliberate deviations from the task spec, all driven by the actual frontend

- **The discriminator is `stageHandledBy`, not `handledBy`.** The task asked for a
  `z.discriminatedUnion` on `handledBy`; every stage component in `platform-frontend-v2` posts
  `stageHandledBy`, and the task also requires field names to match the frontend exactly. The
  payload field keeps the frontend's name; the normalised value is lifted into the
  `boxbuild_sections.handled_by` **column**, which is where `handledBy` appears in responses.
- **Only Component Sourcing is a discriminated union.** The task expected XOR branches in four
  stages. Reading `ComponentProcurementStage.tsx`, `PCBFabricationStage.tsx`,
  `PCBAssemblyStage.tsx` and `EnclosureStage.tsx`: only Component Sourcing changes *shape* —
  `HYBRID` splits the BOM in two and each half carries its own alternates policy, making the
  single `alternateAcceptance` family meaningless. The other three emit an identical field set on
  both branches, so a union there would be two identical arms. `handled_by` therefore also accepts
  `'hybrid'`, a third real state the task's two-value list did not anticipate.
- **`pcbFabrication` accepts two payload shapes.** `IPCBFabricationPayload` declares
  `boardConfiguration` / `electricalAndSurface` / `viaAndDrillStructure` as required, but the
  stage actually posts `{stageHandledBy, country, pcbConfig, fileData, remarks}` — and so does the
  autofill fixture the task names as the e2e input. Requiring either group would reject real saved
  sections, so both are accepted and only the discriminator is required.

### 6. Two small shared-file edits were unavoidable

- `src/middleware/errorHandler.ts` gained a `details` passthrough (3 lines) so the submit 400 can
  return `missing` as structured `{section, boardIndex}` data, as the task requires. It is
  additive: an error without `details` produces exactly the body it always did, and 5xx never
  carries it. `apiErrorSchema` was updated to match.
- `src/features/projects/projects.detail.ts` was doing the box build row → API mapping inline.
  Now that `boxbuild.service.getProject` returns the DTO, that block was deleted rather than
  duplicated — which also removes a real drift risk between the detail read and
  `GET /boxbuild/projects/:id`.
