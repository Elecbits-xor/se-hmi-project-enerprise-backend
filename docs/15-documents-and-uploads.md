# 15 — Documents & the upload pipeline

How every file in the system is received, stored, recorded, attached to a project, read
back and deleted — plus the scenarios and edge cases each path has to survive.

Two things share the work:

- **`documents`** — the general file store. One row for _every_ uploaded file, whatever
  its type, so "all the paperwork for this project" is a single query.
- **`bom_files` / `gerber_files` / `pnp_files`** — the typed engineering tables. They keep
  what a _parser_ pulled out of a file (extracted BOM rows, placements) — data the other
  types have no use for.

`documents` is the **supertype** of those three, the same way `projects` is the supertype
of `cs_projects` and `assembly_projects`: `bom_files.id` **is** a `documents.id`, not a
fresh uuid. One file, one identity, whichever table you reach it through — and a typed row
cannot exist without the document it details, because Postgres says so.

---

## 1. Vocabulary

| Term                 | Meaning                                                                                                                                             |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fileType`           | The path segment in `POST /uploads/:fileType`. One of `bom`, `gerber`, `pnp`, `document`. Decides validation, the S3 prefix and which handler runs. |
| `kind`               | The label on a `documents` row — what the file _is_ to a human. Free text, no enum.                                                                 |
| **typed upload**     | `bom`, `gerber`, `pnp`. Has its own table and a parser.                                                                                             |
| **general document** | `fileType=document`. No table of its own beyond `documents`, no parser.                                                                             |
| **subtype row**      | The `bom_files` / `gerber_files` / `pnp_files` half of a typed upload. Shares its document's id.                                                    |
| **managed document** | A `documents` row that has a subtype row. Read-only from the documents API — its feature owns it.                                                   |

---

## 2. Data model

```mermaid
erDiagram
    organizations ||--o{ documents : "owns (cascade)"
    organizations ||--o{ projects : "owns (cascade)"
    projects ||--o{ documents : "groups, nullable (cascade)"
    documents ||--o| bom_files : "PK = FK (cascade)"
    documents ||--o| gerber_files : "PK = FK (cascade)"
    documents ||--o| pnp_files : "PK = FK (cascade)"
    projects ||--o{ bom_files : "groups, nullable (set null)"
    memberships ||--o{ documents : "uploaded by (set null)"

    documents {
        uuid id PK
        uuid org_id FK "NOT NULL"
        uuid project_id FK "NULL until attached"
        uuid uploaded_by_membership_id FK
        text filename
        text filetype "MIME"
        text filelocation "S3 URL"
        text filekey UK "S3 object key"
        int filesize "bytes"
        text kind "nullable label"
    }
    bom_files {
        uuid id PK "= documents.id"
        uuid org_id FK "pair FK with id"
        uuid project_id FK "own copy of the link"
        jsonb extracted_bom
        jsonb updated_bom
        jsonb merged_source_rows
    }
```

Three things about `documents` are load-bearing:

- **The typed tables are subtypes.** `bom_files.id` is supplied from the `documents` row,
  and `(id, org_id)` points a composite FK at `uq_documents_id_org` — so a typed row can
  never claim an owner its document doesn't have, and can never exist without one. Nothing
  has to look one up from the other: they share the id.
- **`project_id` is kept on both**, deliberately. The typed tables' existing queries and
  indexes go on working untouched. The two copies are written by one transaction and
  nothing else writes either, so they cannot diverge through any current path.
- **The project link is a composite FK** — `(project_id, org_id)` referencing
  `projects (id, org_id)`, the same trick `cs_projects` uses. Attaching a document to
  another org's project is impossible in the database, not merely checked in a service.
  Because `project_id` is nullable and Postgres skips a composite FK when any of its
  columns is NULL, unattached documents pass freely. `org_id` therefore carries its own FK
  as well, or an unattached row would have nothing tying it to a real org.

---

## 3. The upload flow, step by step

One door for every type:

```
POST /api/v1/customer/orgs/:orgId/uploads/:fileType             multipart/form-data
POST /api/v1/platform/organizations/:orgId/uploads/:fileType    (god-mode twin)
```

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant M as middleware
    participant Ctl as upload.controller
    participant P as upload.pipeline
    participant S3
    participant DB as Postgres

    C->>M: multipart: files[] (+ projectId, kind)
    M->>M: authenticate -> loadMembership -> multer (memory)
    M->>Ctl: req.files, req.body
    Ctl->>Ctl: isUploadType? / any files? / read extras
    Ctl->>P: runUploads(db, fileType, files, ctx)

    rect rgb(238, 244, 252)
    Note over P: Phase 1 - validate ALL files
    P->>P: empty? too big? extension? MIME?
    end

    rect rgb(240, 248, 240)
    Note over P: Phase 2 - preprocess ALL files
    P->>P: handler.process (BOM / PnP parse)
    Note right of P: a reject here stores NOTHING
    end

    rect rgb(253, 245, 240)
    Note over P,DB: Phase 3 - per file
    P->>S3: putObject(key, bytes)
    S3-->>P: stored
    P->>DB: BEGIN
    P->>DB: INSERT documents -> returns id
    P->>DB: handler.persist(documentId) -> bom_files / gerber_files / pnp_files
    P->>DB: COMMIT
    end

    P-->>C: 201 { fileType, files[] }
```

### What each phase guarantees

| Phase                 | Does                                                                                                                                            | Why it is separate                                                                                                                                                                                                 |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **1. Validate**       | Per file: non-empty (`422`), within the type's `maxBytes` (`413`), allowed extension (`400`), allowed MIME (`400`).                             | Cheap and type-agnostic. Runs over the whole batch first, so one bad file in five rejects the request before any byte is stored.                                                                                   |
| **2. Preprocess**     | `handler.process` — the BOM and PnP parsers. Gerber and general documents have none.                                                            | Must run **before** storage so an unparseable BOM is never stored, and **outside** the transaction: it is an AI call, and holding a pooled connection open for its duration would starve the pool.                 |
| **3. Store + record** | `putObject`, then one transaction: insert `documents` (which mints the id), then `handler.persist` with that id as the typed row's primary key. | The supertype must be written first, because the subtype takes its identity from it. Both exist or neither. If the transaction throws, the S3 object is deleted before the error propagates, so no orphan is left. |

### The S3 key

```
<keyPrefix>/<orgId>/<uuid>-<sanitised-filename>

bom-files/<orgId>/...      gerber-files/<orgId>/...
pnp-files/<orgId>/...      documents/<orgId>/...
```

The prefix is what the delete path uses for tenant isolation, and what the documents
service uses to tell a feature-managed document from a general one — neither trusts a
client-supplied `kind`.

### Limits

|                     |                                                             |
| ------------------- | ----------------------------------------------------------- |
| Files per request   | 5 (`MAX_FILES`, multer)                                     |
| Hard ceiling / file | 100 MB (multer)                                             |
| Per type            | `bom` 20 MB, `gerber` 100 MB, `pnp` 20 MB, `document` 25 MB |
| Download URL        | presigned, 300 s, minted per request and never stored       |

---

## 4. Where `projectId` and `kind` come from

Both are **optional multipart text parts, sent in the same `FormData` as the files** — not
JSON, not query parameters:

```
FormData
  files      = <File>            (repeated)
  files      = <File>
  projectId  = 0f3c...-uuid      optional
  kind       = inward_invoice    optional
```

They cannot be validated by `validateBody`: that middleware would run before multer, and
the body does not exist until the multipart stream is parsed. The controller validates them
by hand, exactly as it does for `:fileType`.

```mermaid
flowchart TD
    A["POST /uploads/:fileType"] --> B{"fileType == document?"}
    B -- no --> C["ignore projectId and kind<br/>project_id = NULL<br/>kind = fileType"]
    C --> C2["attached later, when a project claims the file"]
    B -- yes --> D{"projectId sent?"}
    D -- yes --> E{"valid uuid?"}
    E -- no --> F["400 Invalid project id"]
    E -- yes --> G["project_id = projectId<br/>composite FK proves it is this org's"]
    D -- no --> H["project_id = NULL<br/>org-level document"]
    G --> I{"kind sent?"}
    H --> I
    I -- yes --> J{"length <= 60?"}
    J -- no --> K["400 kind must be 60 characters or fewer"]
    J -- yes --> L["kind = the label"]
    I -- no --> M["kind = 'document'"]
```

**Both fields are read only when `fileType=document`.** A typed upload ignores them, and
deliberately so: it is attached when a project claims it, and its `kind` is its own type
name. Were a client able to set either, a BOM's document row could disagree with
`bom_files` about which project it belongs to.

`kind` doubles as the discriminator — it says which subtype table, if any, holds the rest
of the row. Unlike `projects.type` it is plain nullable text rather than a `pgEnum`, so
trust it for typed uploads (the pipeline sets it) and treat it as free text otherwise.

So `kind` ends up as one of:

- `bom`, `gerber`, `pnp` — a typed upload, always labelled with its type.
- `document` — a general upload with no label sent.
- anything else — whatever the client sent (`inward_invoice`, `gst_certificate`, …). Free
  text on purpose: a new sort of paperwork costs a Zod change at most, never a migration.

---

## 5. How a file becomes attached to a project

There are exactly two mechanisms, and which applies depends on whether the project existed
when the file arrived.

### Scenario 1 — the project does not exist yet (BOM / Gerber / PnP)

The normal engineering flow: a customer uploads a BOM, _looks at it_, and only then creates
a project from it. There is no project id to send at upload time, because the project is
created **from** the file.

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant U as POST /uploads/bom
    participant PC as POST /component-sourcing/projects
    participant DB as Postgres

    C->>U: files[] (projectId ignored for typed uploads)
    U->>DB: INSERT documents (project_id = NULL, kind = 'bom') -> id
    U->>DB: INSERT bom_files (id = that id, project_id = NULL)
    U-->>C: 201 { result.id = the shared id }

    Note over C: user reviews / edits the parsed BOM

    C->>PC: { bomFileIds: [...], name, boardsCount, ... }
    PC->>DB: BEGIN
    PC->>DB: INSERT projects, INSERT cs_projects
    PC->>DB: UPDATE bom_files SET project_id WHERE id IN (..) AND org_id AND project_id IS NULL
    Note right of DB: RETURNING id
    PC->>DB: UPDATE documents SET project_id WHERE org_id AND id IN (same ids)
    PC->>DB: COMMIT
    PC-->>C: 201 project
```

The claim is what attaches the file, and its `WHERE` is the whole safety story — atomic,
with no TOCTOU window:

- `id IN (ids)` — the files the caller named,
- `org_id = caller's org` — never another tenant's file,
- `project_id IS NULL` — never a file already attached to another project.

If fewer rows are claimed than ids asked for, at least one was missing, cross-org or
already linked, and the whole transaction rolls back with `409 BOM_NOT_LINKABLE` (or
`GERBER_NOT_LINKABLE` / `PNP_NOT_LINKABLE`).

**The document's own `project_id` moves in the same transaction**, using those very ids —
a `bom_files` id _is_ its document's id, so nothing has to be looked up. Without that step,
"every document for project X" would silently omit the very BOM the project was created
from. Assembly claims all three file types this way (`POST /assembly/projects`);
component sourcing claims BOMs only (`POST /component-sourcing/projects`).

### Scenario 2 — the project exists and work is progressing

A member or owner uploads paperwork against a live project: the customer PO, an inward
invoice, a packing list, a test report. The project id is known, so it is sent with the
upload and the row is attached immediately. There is no second step.

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant U as POST /uploads/document
    participant DB as Postgres
    participant L as GET /documents?projectId=...

    C->>U: files[] + projectId + kind=inward_invoice
    U->>DB: INSERT documents (project_id, kind)
    Note right of DB: composite FK rejects another org's project
    U-->>C: 201
    C->>L: list the project's paperwork
    L-->>C: the new file, alongside the BOM / Gerber / PnP
```

### Scenario 3 — a document with no project at all

Company-level papers: KYC certificates, the GST registration, a signed NDA. Omit
`projectId`; the row stays unattached and is still returned by `GET /documents` — just not
under any `projectId` filter.

### Scenario 4 — a general document uploaded before its project exists

Allowed: omit `projectId` and it lands unattached. But note there is **no attach-later
endpoint** for general documents. `PATCH /documents/:id` was deliberately not built,
because every field it could set is already settable at upload. The remedy for a misfiled
document is delete and re-upload. If re-filing becomes a real need, PATCH is where it goes
back.

### Scenario 5 — the same file uploaded twice

Two uploads, two S3 objects, two `documents` rows. Nothing dedupes: there is no checksum
column, and two files sharing a name are legitimately different files. The uuid in the key
means they never collide in S3.

---

## 6. Reading

```
GET /api/v1/customer/orgs/:orgId/documents        ?projectId= &kind= &search= &limit= &offset=
GET /api/v1/customer/orgs/:orgId/documents/:id    -> metadata + downloadUrl
```

These two are the whole documents API. There is no POST, PATCH or DELETE: files arrive
through the upload pipeline and leave through `DELETE /uploads/:fileType`.

The list is org-scoped, newest first, ordered by `created_at` with `id` as the unique
tiebreaker so offset paging cannot skip or duplicate rows. `limit` is 1–100 (default 20),
`offset` >= 0. `search` is a substring over the original filename with LIKE metacharacters
escaped, so a user's `%` matches literally.

The list **includes the BOM / Gerber / PnP files** — that single view is the point of the
table. Filter them out with `kind`, or in the client. A row's `id` is also its typed
table's id, so a client can go straight from a list entry to `GET /bom-files/:id`.

`GET /documents/:id` mints a presigned URL per request. The signature _is_ the
authorization, which is why it is short-lived and never stored; the route has already
proved org membership before minting it.

---

## 7. Deleting — one door

```mermaid
flowchart TD
    F["DELETE /uploads/:fileType { keys }"] --> G{"every key under<br/>keyPrefix/orgId/ ?"}
    G -- no --> H["403"]
    G -- yes --> I["BEGIN"]
    I --> J["DELETE documents WHERE filekey IN keys"]
    J --> J2["cascade: bom_files / gerber_files / pnp_files<br/>-> bom_line_items -> quote lines / offers"]
    J2 --> K["handler.remove (no-op today;<br/>the per-type cleanup hook)"]
    K --> L["COMMIT"]
    L --> M["deleteObjects S3"]
```

**`DELETE /uploads/:fileType`** with `{ keys }` is the only way to remove a file, of any
type, general documents included. The documents routes are read-only.

That is deliberate. A second id-based delete on `/documents/:id` would be trivial to write
— the cascade does the work — but it would bypass `handler.remove`, the one hook a typed
feature has for cleanup that isn't a row delete. One door means one place where that runs.

Note how far the cascade reaches: deleting a BOM's document row takes `bom_files`, its
`bom_line_items`, and their `bom_quote_lines` and `bom_quote_offers` with it. If an id-based
delete is ever added, the UI must say so — from a documents list it looks like removing one
file, and it destroys quote data.

**Rows before objects, always.** If the database delete fails, nothing is removed from S3;
whereas a failed S3 delete only orphans an object, which is harmless and sweepable. The
reverse order would leave a row pointing at nothing.

---

## 8. Edge cases

| Case                                        | Behaviour                                                                                                                                                                                                                |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Unknown `:fileType`                         | `404 Unknown file type`                                                                                                                                                                                                  |
| No files in the request                     | `400 No files uploaded`                                                                                                                                                                                                  |
| More than 5 files                           | `400 Too many files (max 5)`                                                                                                                                                                                             |
| Empty (0-byte) file                         | `422` — batch rejected, nothing stored                                                                                                                                                                                   |
| File over the type's limit                  | `413` — batch rejected                                                                                                                                                                                                   |
| Wrong extension                             | `400` — batch rejected                                                                                                                                                                                                   |
| Wrong MIME (typed uploads)                  | `400`. The `document` type declares no MIME list: scans and exports arrive as too many near-synonymous content types to enumerate, so the extension list is what narrows it.                                             |
| BOM / PnP that will not parse               | `process` throws in phase 2 — nothing uploaded, nothing written                                                                                                                                                          |
| `persist` fails after the S3 write          | Transaction rolls back, the S3 object is deleted, the error propagates. No orphan row, no orphan object.                                                                                                                 |
| `projectId` sent on a BOM upload            | Silently ignored — a typed file is attached by the claim                                                                                                                                                                 |
| `kind` sent on a BOM upload                 | Silently ignored — typed uploads are always labelled with their type                                                                                                                                                     |
| `projectId` that is not a uuid              | `400 Invalid project id`                                                                                                                                                                                                 |
| `kind` over 60 characters                   | `400`                                                                                                                                                                                                                    |
| Claiming a file already on another project  | `409 *_NOT_LINKABLE`, the whole create rolls back                                                                                                                                                                        |
| Claiming another org's file                 | Same `409` — the claim's `WHERE` includes `org_id`                                                                                                                                                                       |
| Two concurrent claims of one BOM            | `project_id IS NULL` in the `WHERE` makes it atomic: one wins, the other gets `409`                                                                                                                                      |
| Deleting a key outside your org             | `403` — the key must sit under `keyPrefix/orgId/`                                                                                                                                                                        |
| Deleting anything from the documents routes | Not possible — they are read-only; use `DELETE /uploads/:fileType`                                                                                                                                                       |
| A typed row without its document            | Impossible — the composite FK needs the document to exist first                                                                                                                                                          |
| A typed row claiming another org            | Impossible — `(id, org_id)` must match the document pair                                                                                                                                                                 |
| Same filename twice                         | Two distinct objects — the key carries a uuid                                                                                                                                                                            |
| Filename with spaces or unicode             | Sanitised into the key (non `[A-Za-z0-9._-]` becomes `_`, last 80 characters kept); `filename` keeps the original for display                                                                                            |
| `S3_BUCKET` unset                           | `500 File uploads are not configured` — the app still boots                                                                                                                                                              |
| Organization deleted                        | Cascades: `documents`, `projects` and the typed tables all go                                                                                                                                                            |
| Document deleted                            | Its subtype row cascades away, and for a BOM so do its `bom_line_items` and their quote lines / offers                                                                                                                   |
| Vendor portal                               | `/documents` is **not** mounted there. Like `bom-files` and `uploads`, the table is scoped by `org_id` alone, so mounting it would expose a two-faced org's customer-side files to its vendor-side members (docs/14 D6). |
| Platform portal                             | Uploads and deletes only, for the org named in the path, attributed to the acting admin. No `/documents` read routes yet.                                                                                                |

---

## 9. Known gaps

1. **A bad `projectId` on upload returns `500`, not `400`.** The composite FK rejects a
   project that is not this org's, but the upload path does not translate Postgres `23503`
   the way a dedicated handler would. Tenant isolation still holds — nothing is written —
   but the status code is wrong for what is an ordinary client mistake. One `try/catch` in
   the documents repository's insert fixes it.
2. **Deleting a project destroys its files outright.** `documents.project_id` cascades —
   the composite FK leaves no choice, since `org_id` is NOT NULL and `SET NULL` would try
   to null it — each typed row cascades off its document, and `bom_line_items` off that. So
   a hard project delete would take the whole enrichment queue with it, and
   `bom_files.project_id`'s own `SET NULL` would never fire. There is no delete-project
   endpoint today, and when one arrives it should be a **soft delete**: a status column,
   the way `org_relationships` goes to `'removed'`, which sidesteps this entirely.
3. **Deleted rows can orphan S3 objects.** Cascades (org or project deletion) remove rows
   without touching S3. A sweeper over the prefixes is the eventual answer.
4. **No rate limiting anywhere in the app.** Upload is the most expensive authenticated
   path there is; it deserves a bucket.
5. **No `audit_log`.** The table does not exist, so no upload, download or delete is
   recorded beyond `uploaded_by_membership_id`.
6. **`MAX_FILES = 5`** is low for a documents tab where someone drags in a dozen scans.
7. **`filename` / `filetype` / `filelocation` / `filekey` are still duplicated** onto the
   typed tables. They stay until the APIs reading them there move to the document row;
   `documents` is the authority in the meantime.
8. **No virus scanning.** KYC means unverified companies uploading PDFs; a `scan_status`
   column plus GuardDuty or a ClamAV Lambda gating reads is the standard answer.
