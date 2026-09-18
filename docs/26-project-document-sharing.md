# 26 — Project document sharing (`document_shares`)

**Status:** built and merged. Migrations `0076`–`0078` are applied — `document_shares` exists,
`documents.project_id` is gone. The platform endpoints (11–13) remain deferred to v2 (D7).
**Supersedes the attachment model described in** `docs/15-documents-and-uploads.md`.

---

## 1. The problem

`documents` today can only be attached to a project by the project's own customer org.
That is enforced in the database, not in a service:

```
-- src/db/schema/documents.ts:80
foreignKey({ columns: [project_id, org_id],
             foreignColumns: [projects.id, projects.org_id],
             name: 'documents_project_fk' }).onDelete('cascade')
```

Because the pair must match `uq_projects_id_org`, `org_id` is forced to be the project's
customer org. Two requirements now break against it:

- a vendor the RFQ was shared with needs to put files on that project (datasheets,
  compliance certificates, packing lists);
- platform staff need to put files on a project (revised drawings, signed paperwork).

Chat already hit this wall and worked around it — a chat attachment is stored with
`project_id = NULL` and reached through `chat_messages.attachment_id` (see the comment in
`src/db/schema/chat.ts`, which lives on `feat/chat` — not on this branch). This plan
generalises that workaround into a first-class table instead of repeating it per feature.

---

## 2. Decision

**`documents` becomes a pure library row. `document_shares` becomes the only link from a
file to a project.**

- `documents` = who owns the bytes (`org_id`, `portal_type`), what they are, where in S3.
  Upload is unconstrained: any org, any portal, no project involvement.
- `document_shares` = "this document is placed on this project, for this audience".
  One row per **(document, project, audience org)**.

`documents.project_id` and `documents_project_fk` are removed in the same migration that
creates `document_shares` (§7).

### 2.1 Why per-audience-org and not per-project

A share row keyed only on `(document, project)` would make every file on a project visible
to everyone on it. That is wrong the day a project has two competing vendors quoting the
same BOM — which is now the normal case after the CS multi-vendor work (`docs/23`). Keying
the audience explicitly makes "vendor B cannot see vendor A's attachment" _unrepresentable_
rather than merely unchecked. Sharing to five vendors costs five rows; that is nothing.

### 2.2 Why the customer self-shares

Once `documents.project_id` is gone there is no other link. A customer uploading to their
own project writes one `documents` row and one `document_shares` row
(`shared_by_org_id = shared_with_org_id = customer org`) in one transaction. The redundancy
is what buys a single uniform read predicate for all three portals — no UNION, no
per-role query variant, one source of truth for "is this file on this project".

### 2.3 Why the portal moves to the audience side

`documents.portal_type` means _the owner's_ face, and every read today predicates on it. A
vendor's file is `portal_type = 'vendor'`; a customer reading it with
`portal_type = 'customer'` would filter it straight out. So the share row carries its own
`shared_with_portal`, and cross-org reads predicate on **that**, never on the document's
own face. The document's `portal_type` keeps its current meaning for the owner's library.

### 2.4 What the database still enforces

`(document_id, shared_by_org_id)` is a composite FK against the existing
`uq_documents_id_org` — so **you cannot share a file you do not own**. That preserves the
unfalsifiable-owner property used throughout the schema; only the _project_ side of the
guarantee moves to a service gate (§6.2).

---

## 3. Schema changes

| Change        | Object                  | Note                                                                                                                                        |
| ------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| **new table** | `document_shares`       | see below                                                                                                                                   |
| **drop**      | `documents_project_fk`  | metadata-only, instant, no rewrite                                                                                                          |
| **drop**      | `documents.project_id`  | same migration; existing links are backfilled as self-shares first (`0077`) — the plan said discard, see §7.1                                |
| **drop**      | `idx_documents_project` | goes with the column                                                                                                                        |
| **keep**      | `uq_documents_id_org`   | `bom_files`, `gerber_files`, `pnp_files` point composite FKs at it (`bom.ts:61`, `gerber.ts:56`, `pnp.ts:60`) — untouched                     |

```
document_shares
  id                      uuid pk
  document_id             uuid  -> documents.id            on delete cascade
  shared_by_org_id        uuid  ┐ composite -> uq_documents_id_org
  project_id              uuid  -> projects.id             on delete cascade
  shared_with_org_id      uuid  -> organizations.id        on delete cascade
  shared_with_portal      portal_type
  note                    text null
  shared_by_membership_id uuid  -> memberships.id          on delete set null
  created_at / updated_at

  unique (document_id, project_id, shared_with_org_id, shared_with_portal)
  index  (project_id, shared_with_org_id, shared_with_portal)   -- one project's file room
  index  (shared_with_org_id, shared_with_portal)               -- source=received, §4.1
  index  (document_id)                                          -- "who has this file"
```

`document_id` and `shared_by_org_id` carry no FK of their own. Both are NOT NULL, so the
composite always applies — the opposite of `documents`, where a nullable `project_id` let
Postgres skip the composite entirely and a separate `org_id` FK had to hold the row up. A
second FK here would only duplicate the same delete path.

`project_id` is **NOT NULL**. A share row means exactly one thing: this file is on this
project. Org-level papers (KYC, certificates) have no project and therefore **no share
rows at all** — they stay in `documents` and are read through the unchanged library path.
Platform reading a customer's KYC stays god-mode, not a share.

---

## 4. How each read resolves

Every project view is the same query with a different `shared_with_org_id`. The portals
differ **only in the gate**:

| Viewer   | Predicate                                                                                  | Gate before the query                                                                                       |
| -------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| Customer | `shares where project_id = P and shared_with_org_id = me and shared_with_portal = 'customer'` | `projects.org_id = me`                                                                                      |
| Vendor   | same, portal `'vendor'`                                                                     | a row in `rfq_recipients (project_id, vendor_org_id)` — `uq_rfq_recipients_project_vendor` exists (`rfq.ts:54`) |
| Platform | **v2 — deferred** (endpoint 13). The gate's platform branch still runs on the WRITE path                        | platform membership, audited                                                                                |

### 4.1 The three read modes

`projectId` and `source` together pick which table drives the query. Two short rules:
**`projectId` present ⇒ always share-driven; `projectId` absent ⇒ `source` decides.** And
**omitting `source` means `owned`, never a mix.**

The client is two tabs — "my drive" and "shared with me" — each with its own project filter,
so these are the four states, and no list ever holds both kinds:

| Tab            | Project filter | Call                           | Self-shares                                              |
| -------------- | -------------- | ------------------------------ | -------------------------------------------------------- |
| My drive       | off            | no params                      | n/a — reads `documents`, not shares                       |
| My drive       | on             | `?projectId=P`                 | **only** these — a self-share is how your file sits on P  |
| Shared with me | off            | `?source=received`             | excluded (`shared_by_org_id ≠ you`)                       |
| Shared with me | on             | `?projectId=P&source=received` | excluded                                                  |

`source=owned` stays accepted as an explicit synonym for the default. The tabs are disjoint,
so nothing needs de-duplicating client-side.

| Mode                                  | Params              | Query                                                                            |
| ------------------------------------- | ------------------- | -------------------------------------------------------------------------------- |
| Files on one project                  | `?projectId=P`      | `shares where project_id = P and shared_with_org_id = me and shared_with_portal = X` — plus `shared_by_org_id = me` unless `source=received` says otherwise. |
| Everything shared **to** me, anywhere | `?source=received`  | the same share query without the project filter                                   |
| My own library (today's behaviour)    | no params           | `documents where org_id = me and portal_type = X` — my uploads, KYC included      |

The middle row is the one that does not fall out of the existing code. An inbound file is
owned by the _sharing_ org, so it can never appear in the org-scoped library query; without
a share-driven mode there is no way to answer "what has been shared with me" other than
asking project by project.

`owned` is the default in both modes, so a caller that passes nothing gets the library exactly
as it is today, and a project list defaults to its own files rather than a mixed one. There is
no `all` — see D8.

Gates: the project mode needs the §4 gate for its portal. `source=received` needs **no**
project check — the share row is already addressed to the caller's org, and the caller's
org is `req.membership.orgId`, not a path value.

---

## 5. API changes

### 5.0 Complete endpoint index

Every route this branch adds or changes, written out in full per portal. `NEW` = did not
exist; `CHANGED` = same path, different behaviour or response; `SAME` = listed only because
it sits next to one that moved and people ask.

**Customer portal**

| Endpoint                                                                     | Status  | What changed for a client                                                                                            |
| ---------------------------------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/customer/orgs/{orgId}/documents`                                | CHANGED | `projectId` now selects a different list, not a filter — it returns the project's file room, including files a vendor or platform put there. New `source=owned\|received`. Rows gain `ownerOrg`. |
| `GET /api/v1/customer/orgs/{orgId}/documents/{id}`                           | CHANGED | Also resolves a file **shared in** by a vendor or platform, with its `downloadUrl`. Previously 404 for those.          |
| `POST /api/v1/customer/orgs/{orgId}/documents/{id}/shares`                   | **NEW** | Put an owned file on a project for one or more audience orgs. Body `{ projectId, audienceOrgIds[], note? }`. 201.      |
| `GET /api/v1/customer/orgs/{orgId}/documents/{id}/shares`                    | **NEW** | Who currently has this file, across all projects. Not paged.                                                          |
| `DELETE /api/v1/customer/orgs/{orgId}/documents/{id}/shares/{shareId}`       | **NEW** | Withdraw one grant. 204. The file stays in the library.                                                               |
| `POST /api/v1/customer/orgs/{orgId}/uploads/{fileType}`                      | CHANGED | The `projectId` form field now creates a share instead of setting a column, and is checked by a service gate rather than a database FK. Self-share only. |
| `DELETE /api/v1/customer/orgs/{orgId}/uploads/{fileType}`                    | SAME    | Deleting a document still removes its grants, now by cascade rather than by the column going with it.                  |

**Vendor portal** — the same five document routes, and the vendor's `projectId` on upload
now works at all, where the database used to reject it.

| Endpoint                                                                   | Status  | What changed for a client                                                                                              |
| -------------------------------------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/vendor/orgs/{orgId}/documents`                                | CHANGED | With `projectId`, returns the RFQ project's file room — **previously always empty**, since a vendor-owned row could never carry a customer's project id. `source` and the new `ownerOrg` row field as above. |
| `GET /api/v1/vendor/orgs/{orgId}/documents/{id}`                           | CHANGED | Resolves a file the customer shared in, with its `downloadUrl`.                                                          |
| `POST /api/v1/vendor/orgs/{orgId}/documents/{id}/shares`                   | **NEW** | Share onto a project the vendor holds the RFQ for. Audience may be itself or the customer — naming another vendor is 403. |
| `GET /api/v1/vendor/orgs/{orgId}/documents/{id}/shares`                    | **NEW** | Who currently has this file.                                                                                             |
| `DELETE /api/v1/vendor/orgs/{orgId}/documents/{id}/shares/{shareId}`       | **NEW** | Withdraw one grant. 204.                                                                                                 |
| `POST /api/v1/vendor/orgs/{orgId}/uploads/{fileType}`                      | CHANGED | `projectId` is now accepted for a project the vendor holds the RFQ for. It was previously rejected by `documents_project_fk`. |

**Platform portal**

| Endpoint                                                              | Status  | Note                                                                                                       |
| --------------------------------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/platform/organizations/{orgId}/uploads/{fileType}`      | CHANGED | `projectId` becomes usable. The file is filed under the TARGET org and face, so the share is that org's.     |
| `GET /api/v1/platform/organizations/{orgId}/documents` and `/{id}`    | v2      | Deferred — D7. No list route exists today.                                                                  |
| `POST\|DELETE /api/v1/platform/organizations/{orgId}/documents/{id}/shares` | v2 | Deferred — D7.                                                                                              |
| `GET /api/v1/platform/projects/{projectId}/documents`                 | v2      | Deferred — D7. God-mode project file room.                                                                  |

**Not a document route, but its output changes**

| Endpoint                                              | Note                                                                                                                                             |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /api/v1/customer/orgs/{orgId}/fab/projects` (create) | Request and response unchanged, but a fab project's Gerbers now appear in `GET /documents?projectId=` — they never did before (§6.7). Assembly and CS were already correct. |

**Deleted:** none. No route is removed and no response field disappears.

### 5.1 Changed

| #   | Endpoint                                                              | What changes                                                                                                                                                                                                                                              | Breaking?                    |
| --- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| 1   | `GET /api/v1/customer/orgs/{orgId}/documents?projectId=`              | project mode reads `document_shares` instead of `documents.project_id`. Existing links are backfilled as self-shares (`0077`), so a project's list carries on showing what it showed before, and now also holds files a vendor or platform put there. Rows gain `ownerOrg`.                                    | No (additive)                |
| 2   | `GET /api/v1/vendor/orgs/{orgId}/documents?projectId=`                | today this can only ever return an empty list — the FK made a vendor-owned row with a customer `project_id` impossible. It starts returning the RFQ file room.                                                                                              | No (purely new capability)   |
| 3   | `GET /api/v1/{customer\|vendor}/orgs/{orgId}/documents` (no projectId) | default (`source=owned`) keeps today's library predicate exactly. `source=received` is a new mode — every inbound share across every project, otherwise unreachable. Rows gain `ownerOrg`.                             | No (default unchanged)       |
| 4   | `GET /api/v1/{customer\|vendor}/orgs/{orgId}/documents/{id}`          | download gate widens from "owned by my org" to "owned by my org **OR** shared with my org on a project I can reach"                                                                                                                                        | No                           |
| 5   | `POST /api/v1/{customer\|vendor}/orgs/{orgId}/uploads/document`       | the optional `projectId` form field now writes a `documents` row **and** a share row in one transaction, behind the new access gate. Today the field is only uuid-checked (`upload.controller.ts:54`) and the database is the sole gate — see §6.2.          | No                           |
| 6   | `POST /api/v1/platform/organizations/{orgId}/uploads/document`        | same, and `projectId` starts being usable at all                                                                                                                                                                                                          | No                           |
| 7   | `DELETE /api/v1/{customer\|vendor\|platform}/.../uploads/document`    | unchanged; share rows disappear via `on delete cascade`                                                                                                                                                                                                   | No                           |

New query param on 1–3: **`source=owned | received`**, per §4.1. **Omitting it means
`owned`** — a caller that forgets the parameter sees only its own files, which is the safe
direction to be wrong in.

- With `projectId` — `owned` (the default) is the caller's own files on that project;
  `received` is what other orgs put there.
- Without `projectId` — `owned` is the library exactly as it exists today, so a caller that
  passes nothing sees no change at all. `received` returns every inbound share across
  every project, otherwise unreachable: those rows belong to the sharing org and never
  match the library's `org_id = me`.

New response fields on 1–4: `ownerOrg: { id, name }` (never null). The **list** rows (1–3) also
carry `sharedWith: { orgs: [{ id, name }], total } | null`, the capped audience preview,
non-null only on rows this org owns (D12); the download route (4) does not.
`project: { id, name } | null` keeps its current shape and meaning.

### 5.2 New

| #   | Endpoint                                                                          | Purpose                                                                                                                                             |
| --- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 8   | `POST /api/v1/{customer\|vendor}/orgs/{orgId}/documents/{id}/shares`              | place an already-uploaded file on a project for one or more audience orgs. Body: `{ projectId, audienceOrgIds: [uuid], note? }` — no portal field, it is derived (D5) |
| 9   | `DELETE /api/v1/{customer\|vendor}/orgs/{orgId}/documents/{id}/shares/{shareId}`  | revoke. Access ends, the file stays in the owner's library — impossible today, where unattaching destroys the only link                              |
| 10  | `GET /api/v1/{customer\|vendor}/orgs/{orgId}/documents/{id}/shares`               | who currently has this file; owner only                                                                                                             |
| 11  | `POST /api/v1/platform/organizations/{orgId}/documents/{id}/shares` + `DELETE …`  | **v2 — deferred.** The platform mirror of 8 and 9                                                                                          |
| 12  | `GET /api/v1/platform/organizations/{orgId}/documents` and `/{id}`                | **v2 — deferred.** Platform can upload for an org today but has no list route; only `upload.platform.routes.ts` exists                     |
| 13  | `GET /api/v1/platform/projects/{projectId}/documents`                             | **v2 — deferred.** God-mode project file room: every share on the project regardless of audience, audited                                  |

### 5.3 Deleted

None.

---

## 6. Blast radius

### 6.1 Database

- Dropping `documents_project_fk` is metadata-only — instant, no table rewrite, reversible
  while no violating row exists.
- **The cascade is the real loss.** That FK is the _only_ referential link
  `documents.project_id -> projects.id`; the column carries no FK of its own. Deleting a
  project currently takes its document rows with it. Here the cascade moves to
  `document_shares.project_id`, and the document itself correctly survives in its owner's
  library — a behaviour change worth stating plainly: **deleting a project no longer
  deletes files.** S3 objects are already swept separately, so this opens no new leak.
- `uq_documents_id_org` and the three typed-file composite FKs are untouched.

### 6.2 Write path — the gate that does not exist yet

Today `projectId` arrives as an optional multipart field on `POST /uploads/document`, is
validated as a uuid and nothing else (`upload.controller.ts:54`), and is passed straight to
the insert (`upload.pipeline.ts:95`). **The database is the only thing rejecting a foreign
project id.** Removing the FK without writing the gate first would let any org attach to
any project.

The gate is one function with three branches, called from the upload path and from
endpoint 8:

- customer — `projects.org_id = caller`;
- vendor — a row in `rfq_recipients (project_id, vendor_org_id)`;
- platform — allowed, audited.

The same function checks the **audience**, which is where D3 lives:

| Sharer   | May name as audience                        |
| -------- | ------------------------------------------- |
| Customer | itself, or any org currently on the project's RFQ |
| Vendor   | itself, or the project's customer org       |
| Platform | the customer org, or any current RFQ recipient |

Naming oneself is not a special case — it is how a file reaches a project at all, since the
self-share is the only link left (§2.2). Rejecting a vendor→vendor audience here is what
keeps §2.1's per-audience key honest: the key makes the leak unrepresentable on read, the
gate stops the row being written in the first place.

Postgres cannot fold this into one FK: the vendor branch _is_ expressible as a composite
against `uq_rfq_recipients_project_vendor`, but the same columns cannot simultaneously
point at the customer-owner pair, and FKs cannot be partial. Accepted: one service gate,
one call site each.

`documents.repository.ts:189 attachToProject(orgId, projectId, keys)` is scoped by `orgId`
only and has the same hole. It is replaced by the share write.

### 6.3 Read path

`documents.repository.ts:86` scopes `org_id = me AND portal_type = X` and optionally
`project_id`. Project mode moves onto the share join; library mode is untouched. Note that
dropping the FK **without** this change would achieve nothing visible — a vendor's row
(`org_id = vendor`) would never appear in the customer's org-scoped list. The read rewrite
is the feature; the constraint is not what blocks it.

### 6.4 Typed file tables

`bom_files`, `gerber_files`, `pnp_files` hang off `uq_documents_id_org` and are unaffected.

This section originally called for restricting shares to `fileType = 'document'`, on the
grounds that a vendor-owned Gerber or BOM on a customer project is something those features
do not expect. **That was checked and dropped — see D10.** They decide project membership
from their own `project_id`, never from `documents`, so a shared typed file is invisible to
them and the restriction would only refuse a legitimate return of a corrected file.

### 6.5 Chat

Unaffected by this branch: chat attachments keep `project_id = NULL` and their
`chat_messages.attachment_id` join, and no upload parameter changes for them.

But the follow-up is now agreed rather than merely possible — **see D11**: a message's
attachment should also write a share, so a file discussed in chat appears in the project's
file room and downloads through the documents API like any other. To be done on the chat
branch, after this merges.

### 6.6 Frontend

- Customer project file list: same endpoint, two new fields (`ownerOrg`, `sharedWith`), and it
  keeps the files it already showed — `0077` backfills them as self-shares (§7.1). Needs a
  "shared by" label and the `source` tabs.
- **The list is two tabs, not one list with a filter** — "my drive" (`source` omitted or
  `owned`) and "shared with me" (`received`), each with its own project filter. They are
  disjoint, so nothing needs de-duplicating client-side (D8, §4.1).
- Rows carry a capped recipient preview, `sharedWith` (D12): up to three orgs plus a total, so
  a row can show who has the file without a call per row. It is **null on every received row**,
  and endpoint 10 — the full list behind "Manage access" — is **owner-only** and answers 404
  for a non-owner. So no recipients column and no manage-access action on the second tab.
- Vendor: a project file room where there was none.
- Sharing UI (endpoints 8–10) is new work on both portals.
- Platform: new list and project-room screens (12, 13) — v2, D7.
- The frontend-facing write-up of all this is note 45 in the notes folder, not this file.

### 6.7 A fabrication bug fixed on the way through

Assembly and component-sourcing mirrored a project's file claim onto `documents`;
**fabrication never did**. `fab.repository.ts` claimed `gerber_files.project_id` and stopped
there, so a fab project's Gerbers were missing from the customer's own
`GET /documents?projectId=` while an assembly project's were present — the same screen
answering differently depending on service type.

It surfaced while rewriting the callers of `attachToProject`: fab was not one of them, and
it should have been. `createWithFiles` now writes the same self-share the other two do,
inside the transaction that already claims the files.

Strictly this is outside §5's scope, and it changes what an existing endpoint returns for
fab projects — from "no Gerbers" to "the Gerbers". That is the behaviour the endpoint was
always meant to have, so it is being fixed rather than preserved. Worth telling the
frontend: a fab project's document list is no longer empty.

### 6.8 Swagger

Per CLAUDE.md §14, endpoints 8–13 must be registered in `documents.docs.ts` /
`upload.docs.ts`, and the changed response schema re-tagged. `docs.json` reflects all of it
before the change counts as done.

---

## 7. Migration and rollout

**Planned as: no backfill. Shipped with one** — see §7.1, which is the record of that
reversal. Still one release, no dual-write phase and no rollback window to hold open:

1. **Generate the migration** — create `document_shares`; drop `documents_project_fk`,
   `documents.project_id`, `idx_documents_project`. Commit the SQL. **Do not apply it.**
2. **Code** — write the access gate (§6.2), move project-mode reads onto the share join,
   add endpoints 8–13, register Swagger.
3. **Apply the migration last**, immediately before push or merge — see §7.3.

As shipped, step 1 became three files so the data move could sit between the two DDL halves:
`0076_add-document-shares`, `0077_backfill-document-shares`, `0078_drop-documents-project-id`.
The DDL was reviewed before `db:generate` ran; the backfill is hand-written, as drizzle-kit
generates no data moves.

### 7.3 Why `db:migrate` runs last, not first

The dev and staging databases are shared. Dropping `documents.project_id` breaks every
other branch and every deployed instance the moment it lands — `documentSelection`
(`documents.repository.ts:45`) selects that column on the customer and vendor document
lists, so running code starts erroring on a query it has always made. Nobody else's work
should stop while this feature is being written.

So the migration is **generated and committed early** (its SQL is part of the review) but
**applied at the very end**, once the API changes are done and the branch is about to be
pushed or merged. The cost of the delay is that Phase 2 code typechecks but cannot be
_run_ against the database until then: `document_shares` does not exist yet and
`documents.project_id` still does. That is why every step needing a live database sits in
Phase 3 of §9.

### 7.1 The backfill: rejected, then written (`0077`)

**What "no backfill" would have cost.** Dropping `project_id` deletes no documents — it
forgets which project each file was on. Every file stays in its owner's library, still listed
and still downloadable by key, but **every project's file list comes back empty** until
someone re-uploads or re-shares. That is what tipped the decision: an empty file room on a
live project reads as data loss to the person looking at it, whatever the rows say.

It was cheap because the old constraint made it unambiguous: `documents_project_fk`
guaranteed `org_id` **is** the project's customer org, so every attached row maps to exactly
one self-share — `shared_by_org_id = shared_with_org_id = org_id`,
`shared_with_portal = portal_type`, for every `documents` row with `project_id IS NOT NULL`.
That is statement 1.

**Statement 2 was not foreseen here.** Box build requirement attachments never used
`project_id` at all — a file is uploaded before the section naming it is saved, so the
section's JSON payload was the only link. Those files would have fallen off their projects
even though nothing about them was "an existing `project_id` link". The migration walks the
payloads with a recursive jsonpath (`$.**.documentId`) and self-shares what it finds, skipping
any reference to a document that is missing, another org's, or filed under another face.

Both statements are idempotent —
`ON CONFLICT ON CONSTRAINT uq_document_shares_document_project_audience DO NOTHING` — so a
re-run, or a file both statements find, is a no-op. Neither shares anything **with a vendor**:
no link that existed before this change ever granted a vendor sight of a file, and inventing
one would be a disclosure the customer never made.

The general lesson: "the column is the only link" was true of the schema and false of the
product. A second link was living in a JSON payload, and only looking for it found it.

---

## 8. Decisions

### D1 — Upload to a project creates a self-share only. **Settled.**

No fan-out to the project's RFQ recipients. A customer uploading to a project with three
vendors gets exactly one share row (`shared_by = shared_with = their own org`).

Fan-out was rejected because it makes the share set a derived thing that has to be kept in
step with RFQ membership forever — a vendor invited _after_ the upload would either miss
the file or need a sync pass, and every future file would be pushed at vendors who may
never quote. Sharing outward stays an explicit act through endpoint 8. Cheap to revisit:
"share to all current recipients" is a UI convenience over the same endpoint, not a schema
change.

### D2 — Revocation on RFQ withdrawal: not handled. **Deferred, and currently moot.**

There is no un-share path today. Nothing in `src/` deletes an `rfq_recipients` row — the
repository only reads it and upserts on re-send, and `syncAcceptedRecipients`
(`component-sourcing.quote.repository.ts:104`) moves a recipient's `status`, never its
membership. A recipient row disappears only by cascade, when the project or the vendor org
itself is deleted, and the share rows cascade away with it.

So the question cannot be answered until an un-share feature exists. When it is built, its
transaction is the natural place to delete that vendor's share rows for the project.

### D3 — No vendor-to-vendor sharing. **Settled.**

A vendor's audience is the project's **customer org** (and platform). A vendor can never
name another vendor as `shared_with_org_id`, so vendor A cannot reach vendor B's files by
any route: the per-audience key of §2.1 makes it unrepresentable in a read, and the write
gate of §6.2 refuses to create the row in the first place.

### D4 — Notifications on share. **Deferred.**

Not in scope. The share row is the natural hook if a chat message or notification is wanted
later.

### D5 — The audience's portal is derived, not supplied. **Settled (step 7).**

The request names audience **orgs** only; `shared_with_portal` is computed. On a given
project an org is either the customer who owns it or a vendor holding its RFQ, and it cannot
be both — a customer cannot send an RFQ to itself — so the face follows from which one it
is. That removes a field a caller could get wrong, and it matters most for the two-faced
companies this system already has: a company holding both a customer and a vendor membership
cannot be handed a file on the wrong side of itself.

### D6 — Platform is never an audience. **Settled (step 7).**

No share row ever names platform as `shared_with_org_id`. Staff read the project file room
through endpoint 13, unfiltered and god-mode (§4), so granting them a row would be a second
path to the same files and a second thing to keep in step. It also sidesteps having to
decide which org id "platform" is. Platform still *creates* shares for others.

**Still coherent with the platform endpoints deferred to v2 (D7):** `uploadForOrg` files a
platform upload under the TARGET org and face, so platform never owns a file here and never
needs to be an audience for one. Staff put a file on a project *as* the customer or vendor,
and that org sees it in its own file room straight away.

### D7 — The platform endpoints (11, 12, 13) ship in v2. **Deferred.**

Nothing in the model changes; only three routes are not built yet. The platform branch of
the gate stays live, because the existing platform upload route still exercises it.

The one real consequence: **in v1 platform can write to a project's file room but has no
endpoint to read one.** Nothing breaks, and no file is lost — the document belongs to the
org it was filed under and appears in that org's list immediately — but staff cannot verify
their own upload landed except through the owning org's view. Accepted for v1.

### D8 — `source` ships as `owned | received`, defaulting to `owned`. `all` is parked. **Settled.**

**No list is ever mixed.** Omitting `source` means `owned`, in both modes. The UI is two tabs —
"my drive" and "shared with me" — each with its own project filter, so a list holding both
kinds would belong to neither. It also means a caller that forgets the parameter sees only its
own files, which is the safe direction to be wrong in.

That settles `all` too. It was offered in §5.1 as an "everything I can see" convenience, and
building it means a real SQL `UNION` of two queries whose arms return different shapes, then
paging the result as one — a lot of machinery for a screen nobody has asked for. With two
disjoint tabs, nothing wants a mixed list at all.

Reopening it costs nothing structurally: one repository function and a schema value, no change
to the tables.

_(Superseded reasoning: this decision first argued `all` was unnecessary because omitting
`source` already returned everything in project mode. That stopped being true once the default
became `owned`. The conclusion is unchanged; the reason for it is not.)_

### D9 — Sharing is open to any member, not owner-gated. **Settled (step 16).**

The document routes are already open to any member, and an upload naming a project already
self-shares, so the write is not new territory. The outward case is the real question, and
the answer is that it introduces no new counterparty: the only orgs a share can name are the
project owner and the vendors already on its RFQ, both chosen by the org before any file
existed. Requiring an owner per file would stall ordinary work for a disclosure the org has
already made.

Weighed against the CS precedent, where forwarding a quote IS owner-gated
(`PUT /quotes/selection`, `requireRole('owner')`). That one commits the org to a price;
this one hands over a datasheet to a party already reading the project. Different stakes.

Reversible in one line — `requireRole('owner')` on POST and DELETE — if the first sensitive
leak says otherwise.

### D10 — A typed file (BOM / Gerber / PnP) may be shared like any other. **Settled.**

§6.4 worried that letting a vendor attach files to a customer's project would let a
vendor-owned Gerber or BOM onto it, which "those features' project scoping does not expect".
Checking the code, the concern does not bite, and it was aimed at the wrong door:

- **The upload path never allowed it and still does not.** `upload.controller.ts:51` reads
  `if (fileType !== 'document') return {}`, so `projectId` is ignored for `bom`, `gerber` and
  `pnp`. That has always been true.
- **The share endpoint does allow it**, because a `bom_files` / `gerber_files` row IS a
  document — they are subtypes sharing its id — so `POST /:id/shares` accepts one.
- **Nothing downstream breaks.** Fab, assembly and CS decide project membership from their
  OWN `project_id` column, never from `documents`. A shared Gerber leaves that column null,
  so those features never see it. What actually happens is that a file shows up in the
  project's file room with `kind: 'gerber'`.

Blocking it would also refuse a legitimate case — a vendor returning a corrected Gerber to
the customer — so no kind allowlist is added. If a reason to restrict appears, the place is
the share endpoint, not the upload path.

### D11 — Chat attachments should become shares, on the chat branch. **Agreed, not built here.**

Nothing in this branch touches chat, and chat needs no new upload parameter: both upload
routes file a document under the CALLER's own org, and a chat attachment simply never names a
project. It is uploaded with `projectId` omitted, lands with `project_id = NULL`, and the
recipient reaches it through `chat_messages.attachment_id`. That was the workaround for the
very constraint this branch removes.

**The gap that leaves.** There are now two ways a file crosses orgs:

| Mechanism        | The grant is             | The recipient reads it through          |
| ---------------- | ------------------------ | --------------------------------------- |
| Chat attachment  | `chat_messages.attachment_id` | the chat thread                    |
| Shared document  | a `document_shares` row  | `GET /documents?projectId=` and `/{id}` |

So a chat attachment still 404s on `GET /documents/{id}` for the recipient even after step 21,
because there is no share row — and it never appears in the project's file room. A file
discussed in chat is invisible on the project's files screen.

**Agreed fix, for the chat branch to pick up:** when a message with an attachment is sent,
write a share alongside it — audience is the thread's counterparty, project is the thread's
project. Attachments then appear in the file room and download through the documents API,
and there is one grant model instead of two.

Additive and small: no schema change, and chat already knows both the project and the
counterparty, so it is one `createShares` call inside the send transaction. Rejected the
larger version — migrating chat fully onto `document_shares` and dropping `attachment_id` —
as a rewrite for little extra gain; `attachment_id` still usefully says which message a file
belongs to.

Worth deciding there, not here: whether revoking such a share should be possible at all while
the message it belongs to still exists.

### D12 — The list carries a capped audience preview, on owned rows only. **Settled.**

A row needs to show who has the file. Without it a client renders the list and then calls
`GET /documents/{id}/shares` once per row — twenty calls for one screen — so the preview is
built server-side, in **one query per page** keyed on the page's ids.

Shape: `sharedWith: { orgs: [{ id, name }], total } | null`, nested rather than two flat
fields so the preview and its count cannot be read apart — a client that has one without the
other renders "+undefined".

Five calls, each of which someone will otherwise re-litigate:

| Question | Answer | Why |
| -------- | ------ | --- |
| How many? | **3**, `SHARE_PREVIEW_LIMIT` | Three chips fit a row at phone width; `total` carries the rest. Raising it later is additive, lowering it is a client-visible break. |
| Scoped to the project in project mode? | **Yes** | A file on two projects would otherwise show project B's vendor on project A's screen. That reads as a leak to whoever is looking at it, even though it is not one. |
| Same org on several projects? | **One slot, counted once** | The row names companies, not grants. `total` is a distinct-org count. |
| On a `received` row? | **`null`** | Who else holds someone else's file is not this org's to enumerate — the same answer endpoint 10 gives a non-owner by 404ing. `null`, not `[]`: an empty array claims nobody has it. An owned file nobody has yet is `{ orgs: [], total: 0 }`. |
| Self-shares? | **Excluded**, as in endpoint 10 | Placing a file on your own project grants it to yourself; listing that puts the viewer's own name in every chip row. |

It does not replace endpoint 10, which stays the full, uncapped list carrying the project,
the note and the `shareId` a revoke needs — none of which belong in a label.

**List only, not the download route.** `GET /documents/{id}` exists to mint a presigned URL;
there is no detail screen behind it, so a preview there would be a query per download for a
field nothing renders. It is left off the schema rather than returned as `null`, because on a
list `null` already means "someone else's file, not yours to ask about" — reusing it for "we
did not look" would make the field mean two different things.

**Implementation note.** The query groups by `(document_id, shared_with_org_id)` and windows
over the *grouped* result, so `count(*) over (partition by document_id)` counts distinct orgs
rather than share rows. Built with the query builder — a `.as('ranked')` subquery with the two
windows as `sql` fragments, filtered on `rn` one level up because a window cannot appear in
`WHERE`. It was first written as raw SQL through the `db.query` escape hatch; the builder
version is a few lines longer but keeps the column references typed, so a rename in
`src/db/schema/` breaks the build here instead of at runtime. No new index:
`idx_document_shares_document` already covers the `document_id in (…)` lookup.

---

## 9. Implementation checklist

Work top to bottom. Phase 1 is one migration and stops; Phase 2 is the code. Nothing in
Phase 2 compiles until step 3 lands, so the order is not optional.

**Progress: built, migrated and merged.** Steps 1–28 are done, except those marked ⊘ (the
platform endpoints, deferred to v2 by D7). The migration is applied — `document_shares` holds
live rows and `documents.project_id` is gone. Steps 29–31 are the post-merge pass and are left
unticked here: they are checks against a running server, not work in this repo.

**The checklist order was wrong from 11 onward.** Steps 11 and 12 each split in two: the
half that only had to survive the schema change is done, but the half that adds new
endpoints cannot be written before the Zod schemas of step 13 exist, because every response
type is a `z.infer<>` of them (CLAUDE.md §14). The order actually followed was **13 → 14 →
11b → 12b → 15**.

### Phase 1 — schema (generated first, applied last — see §7.3)

| #   | Step                                                                                                                                | Touches                                        | ☐   |
| --- | ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | --- |
| 1   | Add the `document_shares` table exactly as §3 defines it — the composite to `uq_documents_id_org`, 2 plain FKs, 1 unique, 3 indexes. It lives **below `documents` in the same file**: it needs `documents`, `projects`, `organizations`, `memberships` and `portalType`, all of which that file already imports, and the barrel re-exports it for free | `src/db/schema/documents.ts`                   | ☑   |
| 2   | Remove `projectId`, `documents_project_fk`, `idx_documents_project`. **Keep `uq_documents_id_org`** — `bom_files`/`gerber_files`/`pnp_files` point composite FKs at it | `src/db/schema/documents.ts`                   | ☑   |
| 3   | `npm run db:generate -- --name add-document-shares`                                                                                  | `migrations/`                                  | ☑   |
| 4   | **Review the generated SQL**: one `CREATE TABLE`, one `DROP CONSTRAINT`, one `DROP COLUMN`, one `DROP INDEX`, and nothing else. Commit the `*.sql` and the `meta/` journal together | `migrations/*.sql` + `meta/`                   | ☑   |

> **This is why the migration was held back to Phase 3.** The database is shared; dropping
> `documents.project_id` breaks every other branch and deployment on contact (§7.3), so it
> was applied only once the API work was done. It landed as three files rather than one:
> `0076` creates the table, `0077` backfills the existing links, `0078` drops the column —
> the backfill §7 had ruled out, and then reinstated. See §7.1.

### Phase 2 — the access gate (before anything can write a share)

| #   | Step                                                                                                                                                | Touches                                            | ☐   |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | --- |
| 6   | Write the gate: customer = `projects.org_id = caller`; vendor = row in `rfq_recipients (project_id, vendor_org_id)`; platform = allowed. 404 not 403 on refusal, so a stranger org cannot confirm a project exists | `src/features/documents/documents.access.ts` (new) | ☑   |
| 7   | Audience rule folded into the same function (D3, D5): the request names audience **orgs**, the face is derived, a vendor may name only itself and the customer | same                                               | ☑   |

> **Pulled forward from step 8:** the gate needs two reads, so they already exist on the
> repository — `findProjectOwnerOrgId` (reads the `projects` supertype, kind-agnostic) and
> `findRfqRecipientOrgIds`, which returns the project's whole RFQ set. The gate takes them
> as `Pick<DocumentsRepository, …>` rather than a hand-written interface, so a rename breaks
> the build instead of drifting (CLAUDE.md §3).
>
> **The gate is three exports, not one.** A single function doing both halves needed the
> portal checks twice and fired one `isRfqRecipient` per audience — N+1 on a project with
> five vendors. It was split:
>
> - `assertCanAccessProject(actor, projectId)` — the three portal branches, once, returning
>   the project's `customerOrgId` and RFQ set. Two queries in one `Promise.all`, whatever the
>   audience count.
> - `resolveAudiences(actor, ctx, orgIds)` — private, pure and **synchronous**; the RFQ set
>   is already in hand, so it is set membership.
> - `prepareShare(...)` — the wrapper, so no caller assembles the halves by hand or skips the
>   first.
>
> **Bonus for steps 10 and 21:** `assertCanAccessProject` is also the READ gate of §4 — the
> same three branches decide who may look at a project's file room, so there is one answer
> to "may this org reach this project" instead of a read copy that can drift from the write
> copy.

### Phase 2 — data + rules

| #   | Step                                                                                                                                       | Touches                        | ☐   |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | --- |
| 8   | Repository: `createShares` (upsert), `deleteShare`, `listSharesForDocument`, and **one** `listShares` covering both §4.1 project modes — see the note below. The gate's lookups are already in | `documents.repository.ts`      | ☑   |
| 9   | Repository + service: **`attachToProject` deleted**. Its callers — the assembly, CS and fab project-create transactions — now write self-shares through `createShares`, which took `documentIds[]` to suit. Fab is new here, see §6.7 | `documents.repository.ts`, `documents.service.ts`, `assembly.repository.ts`, `component-sourcing.repository.ts`, `fab.repository.ts` | ☑   |
| 10  | Repository: `list` loses its `projectId` filter and its project joins entirely — the project mode is `listShares`, not a variant of `list`. `documentSelection`, `DocumentRow` and `findById` drop their project columns too | `documents.repository.ts`      | ☑   |
| 11a | Service: `recordUpload` writes the document **and** its self-share; `listDocuments` covers all three modes of §4.1 — library, project room, and the cross-project inbox — the project branch gated | `documents.service.ts`         | ☑   |
| 11b | Service: `shareDocument` / `revokeShare` / `listDocumentShares`, all behind `assertOwnedDocument`. Share returns the file’s whole audience, not just the new rows | `documents.service.ts`         | ☑   |
| 12a | DTO: `toDocument` (library, project always null) + new `toSharedDocument` (project from the share). Pure, no I/O — CLAUDE.md §3            | `documents.dto.ts`             | ☑   |
| 12b | DTO: `ownerOrg` on both mappers, plus `toShare`. **No per-row `source`** and no `viewerOrgId` argument — see the note below | `documents.dto.ts`             | ☑   |
| 13  | Schemas: `source` enum (`owned \| received` only, D8) on the list query; `ownerOrg` on the document (no per-row `source`); request + response for endpoints 8–10, `.openapi()`-tagged | `documents.schema.ts`          | ☑   |
| 14  | ~~Types in `documents.types.ts`~~ — **folded into 13**: this feature has no such file, its response types are already `z.infer<>` beside the schemas | `documents.schema.ts`          | ☑   |

> **Step 8 notes.**
>
> _One `listShares`, not two._ The checklist named `listProjectShares` and
> `listReceivedShares`. They are the same joins, filters and paging with one predicate
> different, so they went in as a single function: `projectId` given is a project's file
> room, `projectId` omitted is everything shared with the org. Two copies would only be two
> things to keep in step.
>
> _`source=all` is not implemented_ — and will not be. See **D8**: with two disjoint tabs
> nothing wants a mixed list, and building it means a `UNION` of two differently-shaped
> queries paged as one. `owned` and `received` stay single predicates.
>
> _`source` is a query parameter only, and appears on no row._ It was to have been derived
> per row in the DTO (`ownerOrgId === viewerOrgId`), which is why step 12b once passed the
> DTO a `viewerOrgId`. D8 removed the need: a list is never mixed, so the tab that asked
> already knows which kind it holds, and a per-row copy would only restate the query back to
> the caller. The repository never learns who is asking in order to shape a row, and the DTO
> takes no viewer — `ownerOrg` alone carries everything the second tab needs to label a file.

> **Step 11a note — what the upload path does now.** `recordUpload` runs the gate *before*
> the insert, so an upload naming a project the caller cannot reach fails without leaving an
> orphan row; then it writes the document and a self-share on the same `repo`, which the
> pipeline has already bound to its transaction. Self-share only (D1) — putting a file in
> front of anyone else stays an explicit act, never a side effect of uploading. Platform
> uploads need no special case: `uploadForOrg` files the document under the target org and
> face, so the gate sees that org as the actor and the self-share is that org's.

> **Caught in review, after 11a was first written.** `listDocuments` destructured the query
> without `source` and never passed it on. The project room ignored the filter (an unhonoured
> narrowing, tolerable), but worse, `source=received` with no `projectId` fell through to the
> library — so a caller asking for their inbox got their own files back. Wrong data, not
> missing data, and it typechecked perfectly: an unused destructure is invisible to the
> compiler. Fixed by branching on `projectId || source === 'received'`.
>
> `source=owned` without a project still falls to the library on purpose: the library holds
> the org-level papers (KYC, certificates), which sit on no project and so have no share row.
> Answering “my files” from `document_shares` would silently drop them.

### Phase 2 — HTTP surface

| #   | Step                                                                                                     | Touches                                                     | ☐   |
| --- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | --- |
| 15  | Controllers for endpoints 8–10, plus a `callerActor` helper carrying `membershipId` (the reads keep the narrower `callerScope`) | `documents.controller.ts`                                   | ☑   |
| 16  | Customer + vendor routes for 8–10. **Open to any member** (D9), matching the reads and uploads             | `documents.routes.ts`, `documents.vendor.routes.ts`         | ☑   |
| 17  | ~~New platform document routes (endpoints 11–13)~~ — **v2, deferred**                                    | —                                                           | ⊘   |
| 18  | ~~Mount the platform router~~ — **v2, deferred**                                                          | —                                                           | ⊘   |
| 19  | Upload path — **verified, no change needed**. `recordUpload` (11a) already gates and self-shares; every `projectId` in `src/features/uploads/` is passthrough, so the meaning changed under the plumbing, not the plumbing | — | ☑   |
| 20  | ~~Restrict project attachment to `fileType = 'document'`~~ — **dropped**, see D10                          | —                                                           | ⊘   |
| 21  | Download gate: `getDocument` tries ownership, then audience via a **new** `findSharedById` — a separate read, not a looser `findById`, which is the ownership check behind share/revoke | `documents.repository.ts`, `documents.dto.ts`, `documents.service.ts` | ☑   |

### Phase 2 — documentation and static checks

None of these need a database, so the branch closes out fully before the migration lands.

| #   | Step                                                                                                                        | Touches                                    | ☐   |
| --- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | --- |
| 22  | Registered 8–10 (six paths, both faces via the `ORG_FACES` loop). **Also corrected two existing entries**: the list said `projectId` filters the same list, the detail said nothing about shared-in files | `documents.docs.ts`                        | ☑   |
| 23  | Upload `projectId`: replaced “the database enforces that pairing” — false twice over — with the gate rule, and said it self-shares only | `upload.docs.ts`                           | ☑   |
| 24  | ~~Wire the platform docs registration~~ — **v2, deferred** with step 17                                    | —                                          | ⊘   |
| 25  | Structured logs on share and revoke, in the controller where `req.log` already carries the request id (CLAUDE.md §6). Ids only, no filenames | `documents.controller.ts`                  | ☑   |
| 26  | `npm run typecheck` clean — passes without the migration, as expected; it reads the TS schema, not the database              | —                                          | ☑   |
| 27  | `prettier --check` on the 15 touched `.ts` files only — clean. A bare `npm run format` would restamp ~120 untouched files    | —                                          | ☑   |

### Phase 3 — apply the migration, immediately before push or merge

Everything below needs the real schema. Announce it first: the moment step 28 runs, other
branches and deployments pointing at this database lose `documents.project_id` (§7.3).

| #   | Step                                                                                                                                                                                   | Touches | ☐   |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | --- |
| 28  | `npm run db:migrate` — **applied.** Verified against the database, not the journal (`db:migrate` reports success while skipping): `document_shares` exists and carries live rows, `documents.project_id` is gone | —       | ☑   |
| 29  | `/docs.json`: **pre-verified at step 22** by building the document directly — six paths, plus `DocumentShare`/`DocumentShareList` components. Re-confirm on the running server | —       | ☐   |
| 30  | Manual pass: customer self-share → vendor sees it; vendor share → customer sees it; **vendor B sees neither**; `source=received` with no `projectId`; KYC still lists with no share row | —       | ☐   |
| 31  | Redeploy anything else running against this database before handing the branch over                                                                                                      | —       | ☐   |

### 9.1 Note on auditing

CLAUDE.md §13 asks for an `audit_log` row on consequential mutations, but **no `audit_log`
table exists in the schema today** — nothing in `src/db/schema/` defines one. Until it does,
step 26 means structured `req.log` entries: who shared what, to which org, on which project,
and every platform god-mode read of endpoint 13. Revisit when the audit table lands.

### 9.2 Review findings, fixed before commit

A read-through of the finished branch turned up two defects. Both are fixed; recorded because
each is a shape of mistake that will recur.

**1. Re-sharing without a note erased the existing one.** `createShares` upserts with
`set: { note: excluded.note }`, and `note` is optional — so a caller re-sharing to an audience
that already had the file wrote `NULL` over whatever note was there. Reachable in one step:
share to vendor A with a note, then share to A and B without one, and A's note is gone. Worse,
the Zod schema has no way to send an explicit null, so the overwrite could only ever be
accidental — there was no intent it could have been serving.

Fixed with `coalesce(excluded.note, document_shares.note)`: a new note replaces, an omitted one
leaves the old alone. The rendered statement was checked rather than assumed —
`do update set "note" = coalesce(excluded.note, "document_shares"."note")`.

The general lesson: an upsert's `SET` clause is a silent overwrite of every column it names,
and "the caller did not mention it" is not the same as "the caller wants it cleared".

**3. The project-name lookup had no fabrication arm.** `projectName` is coalesced across the
detail tables because `projects`, the supertype, has no name — but the coalesce and its joins
covered only `cs_projects` and `assembly_projects`. Copied straight from the old
`documentSelection`, which had the same gap.

It had never mattered: fab projects had no documents attached, so no fab row ever reached that
query. **Fixing §6.7 is what exposed it** — Gerbers now land in the file room, and every one of
them would have rendered with an empty project name. Fixed by adding `fab_projects` to both
coalesce expressions and all three joins. Checked the rest of the codebase for the same
pattern; there is none.

The general lesson: a bug that is unreachable is still a bug, and fixing an unrelated gap can
be what makes it reachable. The schema comment even said “a new project kind adds a coalesce
arm here” — fabrication was not new, merely never exercised.

**2. `revokeShare` was scoped by org but not by face.** Every other path here is bounded by
`(org, portal)` — `findById`, `list`, `findSharedById`, `requireDocumentOwner`. `deleteShare`
took only the org, so a two-faced company's vendor side could revoke, blind and by id, a grant
its customer side had made: one it cannot see, cannot list, and did not create.

Fixed by routing the revoke through `requireDocumentOwner`, via a new `findShareById` that
resolves the share to its document first. Low severity — same org, and it needs a share id —
but it was the single place the face boundary leaked, sitting next to `listDocumentShares`,
which gets it right.

The general lesson: when a resource is addressed by its own id rather than by its parent's,
the scoping that the parent's path enforced has to be re-established deliberately.

---

## 10. Follow-up: the audience preview (D12)

Built after the branch merged, on `feat/document-share-preview`. No schema change, no
migration — one query, one response field.

| #   | Step                                                                                                                                                 | Touches                     | ☐   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------- | --- |
| 32  | `sharedWith` on the document shape, nullable, with its own `orgs`/`total` object. `DocumentSharedWith` exported for the mappers                        | `documents.schema.ts`       | ☑   |
| 33  | `listSharePreviews` + `SHARE_PREVIEW_LIMIT = 3`: a `.as('ranked')` subquery with both windows as `sql` fragments, one query per page, keyed on the page's ids | `documents.repository.ts`   | ☑   |
| 34  | `sharedWithFor` builds the `Map` once per page; `listDocuments` passes it on the owned paths and withholds it on `received`. `getDocument` is untouched — the download route carries no preview | `documents.service.ts`      | ☑   |
| 35  | `toDocumentBase` (no preview) under `toDocument` (list) and `toDocumentDetail` (download), so the download paths cannot pick the field up by accident | `documents.dto.ts`          | ☑   |
| 36  | List and detail descriptions: the cap, the project scoping, and why `null` ≠ `[]`                                                                     | `documents.docs.ts`         | ☑   |
| 37  | `npm run typecheck` + `npm run build` clean; `prettier --write` on the five touched files                                                             | —                           | ☑   |
| 38  | Live read-only pass: totals matched a distinct-org count per row, ordering, received rows null, detail consistent with the row                        | —                           | ☑   |
| 39  | Seeded pass inside a rolled-back transaction — the cap, the ordering, the dedupe and the self-share exclusion, none of which the live data exercises  | —                           | ☑   |

**What the seeded pass caught that the live data could not.** The database holds one outward
grant in total, so every assertion about *more than one* audience — the cap, "newest first",
one-slot-per-org — passed vacuously against real rows. Seeding four audiences on one project,
the same org again on a second, and a self-share alongside them is what actually exercised the
`GROUP BY` and the `row_number()`. Same lesson as the C2 read paths: the zero case exercises
none of the logic the feature exists for.

**And one thing it proved about the feature rather than the code.** A file appears in your own
project room only through your own self-share, so the preview is only ever asked for on rows
that already have one. A project the owner has not self-shared onto returns nothing at all —
not a row with an empty audience.
