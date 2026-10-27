# 43 — Linking a project to another project

A customer relates two of their own projects. **Decided: a new `project_references` table.
`project_links` is not touched.** Nothing here is implemented yet.

The short version: **this is a bookmark, not a copy.** It carries no data, so it cannot leak
anything, and it stays entirely clear of the copy machinery that quote mirroring runs on.

---

## 1. The case

A customer owns a box build and separately buys the long-lead parts themselves. They want the two
projects to point at each other. Optional, and purely a note to self.

That is the whole feature. **Both ends are projects the same customer owns.**

### What this is not

Three things were considered and are **out of scope**. They are recorded because each was planned
in an earlier draft, and someone will otherwise re-propose them:

- **Linking a project to an RFQ.** A vendor receiving an RFQ would create its own project and
  mark it "this is for RFQ X". Not doing it. §2 explains how much simpler everything is without
  it, and §9 what it would have cost.
- **Any vendor-side API.** There is no vendor tree, no RFQ tab, no second router. The owning side
  of a reference is always a customer-face project, and both ends belong to one org.
- **Folding the Elecbits auto-copy into this table.** `project_links` keeps it. See §2.

---

## 2. Decision: a new table, and `project_links` stays

### Why not extend `project_links`

It holds one thing: the project Elecbits creates automatically from a customer's, to price an
RFQ against. Its two ends are **different orgs** — the customer's project and Elecbits' copy —
and it sits on the live pricing path.

A customer-to-customer reference shares none of that. Both ends are one org, nothing is copied,
and nothing prices anything.

### What keeping them separate avoids

Every one of these would have been dragged in by sharing a table, and all of them disappear:

| Avoided | Why it would have existed |
|---|---|
| A `kind` or `is_automatic` column | to tell a bookmark from a copy in a shared table |
| A `project_copy_links` view | to keep a bookmark off the money path |
| Switching seven readers onto that view | the step an earlier plan called *"the one to test hard"* |
| Swapping the copy's unique constraint for partial indexes | to let both kinds share one key |
| Migrating 146 live rows | they would all have needed a discriminator |
| A `rfq_recipients` unique index | only needed for an RFQ-end foreign key |

**The mirroring problem disappears rather than being solved.** `findCopyOrigin`
(`fab.quote.repository.ts`, `assembly.quotes.repository.ts`) asks only *"does this project have a
row in `project_links`?"* — no org filter, no status filter, and a `limit(1)` with no `ORDER BY`.
Had references shared that table, a user-made link on a fab or assembly project would have been
indistinguishable from a copy, and a forwarded quote would have mirrored onto a project the
customer never shared. Nothing written here touches `project_links`, so that code stays correct
without being modified, tested, or even read.

### The one thing the new table gets that extending could not

Both ends belong to the same org, so the table carries **one** `org_id`, used in both composite
foreign keys. "Both ends are mine" becomes a fact the database enforces rather than a rule a
service remembers — a cross-org reference is not rejected, it is unstorable.

`project_links` needs two org columns precisely because its ends are different orgs. This case
has no such need, and collapsing them is only possible in a table of its own.

### What it costs

One mild awkwardness: `project_links` means "an Elecbits copy" while carrying a generic name.
Renaming it would be clearer and is explicitly **not** done here — it is a live table on the
quote-mirroring path, and this feature's whole value is not touching that path.

---

## 3. The schema

```sql
create table project_references (
  id                        uuid primary key default gen_random_uuid(),

  -- The project the reference sits on, and the one it points at.
  project_id                uuid not null,
  referenced_project_id     uuid not null,

  -- ONE org: both ends belong to it. Used in both composite FKs below, which is what makes
  -- "both ends are mine" unforgeable rather than merely validated.
  org_id                    uuid not null,

  note                      text,

  created_by_membership_id  uuid references memberships (id) on delete set null,
  created_at                timestamptz not null default now(),
  updated_at                timestamptz not null default now(),

  -- Composite, against projects (id, org_id) — the same pattern project_links and
  -- rfq_recipients use. The SAME org_id in both is the point.
  constraint fk_project_references_project
    foreign key (project_id, org_id) references projects (id, org_id),
  constraint fk_project_references_referenced
    foreign key (referenced_project_id, org_id) references projects (id, org_id),

  -- One reference per UNORDERED pair: A->B and B->A are the same statement, so the
  -- second is a collision rather than a new fact. A functional index because Postgres
  -- has no constraint form for an expression; it enforces exactly the same thing.
  -- (Declared below as an index, since it cannot live in the table body.)

  -- A project cannot reference itself.
  constraint ck_project_references_not_self check (project_id <> referenced_project_id)
);

create unique index uq_project_references_pair
  on project_references (least(project_id, referenced_project_id),
                         greatest(project_id, referenced_project_id));

create index ix_project_references_project    on project_references (project_id);
create index ix_project_references_referenced on project_references (referenced_project_id);
```

Both indexes earn their place — §4 reads the table from both ends.

### Notes on what is deliberately absent

**No `status`.** `project_links` has `active | cancelled` and **nothing ever sets `cancelled`** —
verified across the codebase. A reference is removed, not cancelled.

**No `is_automatic`.** Nothing here is created by automation. The one automated relationship in
the system is the Elecbits copy, and it stays in `project_links`.

**No second `org_id`, and no RFQ column.** Both ends are the caller's own projects.

**FKs stay `NO ACTION`,** matching `project_links`. There is no project delete endpoint and no
soft-delete column, so this only arises during manual cleanup, and a reference is history as much
as it is a pointer.

---

## 4. Direction: one row, read from both ends

Storage is one-way. A row means *"this project points at that one"*.

| Question | Query |
|---|---|
| What does A point at? | `project_id = A` |
| What points at A? | `referenced_project_id = A` |

The read runs both in one query with an `OR`, and the DTO marks each row with which end the
reader is on — see §8 for the naming.

**The API returns both ends; the tab renders one.** The table lists only the links the open
project made. A row the reader did not create, cannot find on the other project's terms, and can
nonetheless unlink from here was the confusing half of this tab, and no pair of words for the two
ends made it less so — `incoming`/`outgoing`, then "added here"/"added there", then "added
here"/"added elsewhere", each rejected in turn for the same reason: the second one has to explain
itself before it means anything.

So the second end stops being a row — but it is not dropped from the response, because it still
answers a question the picker has to ask. See §6.

**Many-to-many, but a pair may be linked only once.** A project may reference many and be
referenced by many — what it may not do is be linked to the same project twice. `A → B` and
`B → A` are the same statement, not two, so the reverse collides.

Enforced by `uq_project_references_pair`, which normalises the pair with `least`/`greatest`
so the index is blind to which end was typed first. A plain unique on the ordered columns
would have stopped only the identical direction and left the reverse free — and two rows for
one relationship means the tab shows the pair twice and unlinking means deleting both.

The service checks both directions before inserting, so a repeat is answered with a sentence
and the id of the existing link rather than a constraint violation. The index is what makes
the rule true; the check makes it explicable.

Every read is scoped `org_id = <caller>`. Here that is belt-and-braces — the composite FKs already
make another org's project unstorable — but it keeps the query honest.

---

## 5. The guards

| | Rule |
|---|---|
| May create | any org, on a project it owns |
| The other end must be | a project the same org owns |
| Visibility | rows where `org_id` is the caller's — which is all of them, by construction |

No cross-org case, so no sharing rule, no `rfq_recipients` check, and nothing that can degrade
when a share is revoked. Any project may reference any other of the same org, of any kind — a
sourcing project may point at a box build. **We do not restrict what links to what; that is the
customer's business.**

---

## 6. Where it appears

A **Linked projects** tab on the customer's project page, third position, directly after
Documents.

```
Summary · Documents · [Linked projects] · Quotes · Vendors · Analytics · PO & PI · Payments
```

The customer tab bar (`QUOTATION_TABS`, `src/constants/Customer/pcb/quotations.constants.ts`) runs
in three groups, left to right: what the project **is** (Summary, Documents), what it **costs**
(Quotes, Vendors, Analytics), then what **commits money** (PO & PI, Payments). A reference carries
no price and commits nothing, so it belongs to the first group — and that group ends at Documents.

`PROJECT_TABS` (`src/constants/Common/navigation/routes.constants.ts`) gains one value. The bar is
built from it and a `?tab=` it does not know falls back to Summary, so the value has to be added
there rather than typed into the tab list.

**No tab on the RFQ screen**, and nothing on the vendor side at all (§1).

### The picker locks what it cannot offer

The tab shows one direction, but `uq_project_references_pair` does not care about direction: a
project that linked to this one cannot be linked to again from here, and the server answers 409.
That project is therefore unpickable while appearing nowhere in the tab behind the dialog.

So the picker shows an unpickable project **locked rather than hidden**, the way the Send RFQ
picker shows a vendor already on the RFQ, and names the reason at the end of the row:

| Case | Label |
|---|---|
| this project linked to it | `Already linked` |
| it linked to this project | `Linked from that project` |
| it is this project | `This project` |

The second label is the one that earns its place. Hiding these was answering the wrong question —
someone who knows a project exists and cannot find it in the list learns nothing from its absence,
and a greyed row with no explanation reads as a bug.

This is also why the response keeps returning both ends after the tab stopped rendering them: the
picker is the reader of the second end. Nothing on the server changed for any of this.

---

## 7. The API surface

One tree. Paths under `/api/v1/customer/orgs/:orgId`.

| | Method & path | What it does | Guard | Status |
|---|---|---|---|---|
| 🆕 **NEW** | `GET /projects/:projectId/references` | both ends; the tab renders one, the picker reads the other | `project-reference:view` | ✅ **built** |
| 🆕 **NEW** | `POST /projects/:projectId/references` | point this project at another I own | `project-reference:create` | ✅ **built** |
| 🆕 **NEW** | `DELETE /projects/:projectId/references/:referenceId` | remove it | `project-reference:delete` | ✅ **built** |
| ➖ unchanged | `POST /sourcing/projects` | `referencedProjectId` was built, then dropped — §8 | — | **not touched** |
| ➖ unchanged | `POST /assembly/projects` | same | — | **not touched** |
| ➖ unchanged | `POST /fab/projects` | same | — | **not touched** |
| ➖ unchanged | `POST /boxbuild/projects` | same | — | **not touched** |
| ➖ unchanged | `GET /projects` | the picker reads it as-is | — | **not touched** |
| ➖ unchanged | `PATCH /{service}/projects/:projectId` | deliberately not touched — §10 | — | **not touched** |
| ➖ unchanged | the project detail read | not widened — reused by a vendor-facing route | — | **not touched** |
| ➖ unchanged | everything on `project_links` and the copy endpoint | §9 | — | **not touched** |

Status is **backend only**. The three new routes are built, mounted, gated and documented.
Nothing else in the tree changed: the four create endpoints are back to exactly what they were
before this branch.

The guards are the keys `sync:permissions` derived (§7, below) — not the `PROJECT.VIEW` an
earlier draft guessed at, which does not cover writes and would have let any reader link.

Because Swagger is generated from the Zod schemas (CLAUDE.md §14), removing the field from the
four create schemas also removed it from `/docs.json` — nothing to un-document by hand. Verified
by building the OpenAPI document: `referencedProjectId` appears exactly **once**, in the
`CreateProjectReference` body of `POST .../references`, where it belongs.

The three new routes live in `src/features/project-references/`, with the usual file set
(CLAUDE.md §3) and their own `*.docs.ts` (CLAUDE.md §14).

**Mount before `/projects`.** `orgScoped.use('/projects', projectsRoutes)` matches on PREFIX, so
mounted the other way round a references request enters `projectsRoutes` first, runs its
router-level `authenticate` + `loadMembership`, matches nothing, falls through, and runs both
again — two membership lookups per call. `customerChatRoutes` is mounted ahead of `/projects` for
exactly this reason and carries the comment explaining it.

**The tab reads its own endpoint**, rather than an array added to the project detail. That is what
PO & PI and Payments already do, and it keeps a feature nobody has opened off every project read.

### The write permission

`PERMISSIONS.PROJECT` holds only `VIEW`, so the two writes need a new key — and it is **derived,
not hand-written**. `npm run sync:permissions` scans for org-scoped routes with no gate, derives a
`resource:action` key, adds it to `permission-seed.json` **in Standard Access** (an ungated route
was open to every member, so existing members keep exactly that), inserts the `checkPermission`
call, and regenerates `PERMISSIONS` for backend and frontend.

So: write the routes ungated, run the sync, read back what it chose.

```bash
# see the plan, change nothing
npm run sync:permissions -- --dry-run

# write the files; leave the database for merge time
npm run sync:permissions -- --no-db
```

`--no-db` on purpose: the seed is written to the database at merge, beside the migration,
rather than from a branch that might be dropped (§11.7). Drop the flag to do both.

**What it chose:** `project-reference:view`, `project-reference:create`,
`project-reference:delete` — resource-specific, which is better than a widened
`PROJECT.UPDATE`: this feature can be revoked without touching project editing.

What it touched, in one run:

| File | Change |
|---|---|
| `project-references.routes.ts` | inserted the three `checkPermission(...)` calls |
| `permissions/seed/permission-seed.json` | the three keys, filed under Standard Access |
| `shared/constants/permissions.ts` | regenerated `PERMISSIONS.PROJECT_REFERENCE` |
| `permissions/permissions.constants.ts` | the informational route map |
| the **frontend**'s `permissions.constants.ts` | regenerated there too, in one pass |

It also gated the **notifications** routes, which were ungated before this work and are
nothing to do with it. Unavoidable: the tool scans every ungated org-scoped route and has
no way to narrow to one feature. Worth knowing when reading the diff — those files are not
part of this change, and validation went from 28 findings to 21 because of them.

---

## 8. Creating a reference

### At project-create time — built, then dropped

An optional `referencedProjectId` on all four create payloads was built and then **removed
before merge**. It is not in the schemas, the services, the composition roots or `/docs.json`;
`POST /projects/:projectId/references` is the only way a link is made.

**Why it went.** The confusion is in the shape, not just the form. A reference has two ends, and
the tab names them relative to the project you are standing on — `references` on the one that
made the link, `referenced_by` on the one it names. At create time there is no project to stand
on yet, so neither word has an anchor, and a field offering to link a project that does not exist
to one that does invites exactly the wrong mental model: that something is being copied in.

The flow it was meant to shorten is already short — open the project, Linked projects, Link a
project — and that flow puts the reader on one of the two ends, which is what makes the two words
mean something.

**Why it was removed rather than left dormant.** It was published API: documented on four create
endpoints in `/docs.json`, accepted by the server, and sent by nobody. That is how a field becomes
a mystery. Nothing had shipped, so removing it cost one rebase; removing it after a release would
have cost a deprecation. The branch had already turned up the cautionary version of this —
`MECHANICAL_QUOTE_FORWARD` gating `mechanical_sourcing`, two dead things propping each other up
that only a regeneration exposed (§12, Phase 4).

**What came out with it:** the field on all four create schemas, the `references` dependency on
four create services, the seven composition roots that supplied it (four controllers, three in
`projects.detail.ts`), `referencedProjectIdField`, and `assertTargetOwned` — whose only callers
were those create paths. `addReference` checks ownership of both ends itself, so nothing was lost
with it.

**If it comes back**, it will be for bulk import or project templating, where one call really does
create a project and link it. Worth re-adding then, shaped by a caller that exists.

### One operation, one caller

```ts
addReference(ctx: { orgId, membershipId }, input: { projectId, referencedProjectId })
```

`POST .../references` and nothing else. It takes no transaction and does not need one: it is a
single insert, after two ownership reads and a duplicate check.

### Naming the two ends in the response

Each row is returned with which end the reader is standing on:

```ts
relation: 'references' | 'referenced_by'
```

Named for the table's own verb rather than a direction. Nothing travels — a reference is a
statement, and the only question is who made it. `incoming`/`outgoing` borrowed a mail metaphor
that has to be translated before it means anything, and `source`/`target` is worse still, because
both ends are a source and a target depending on where you stand.

**No user-facing name was ever found for the second end**, and in the end none was needed. The UI
tried `incoming`/`outgoing`, then two titled groups, then a column reading "Added here" / "Added
there", then "Added elsewhere" — each one needing a sentence of explanation before it meant
anything, which is the tell that the distinction did not belong on screen. The field stays in the
API because the picker uses it (§6); the table filters on it and shows one end. A name that keeps
needing a gloss is usually a sign the thing it names is not what the reader came for.

---

## 8a. Done alongside: the `/component-sourcing` alias is removed

**Not part of this feature.** Recorded here because it lands in the same branch and will
show up in the diff — a reviewer should know it is a deliberate, separate decision rather
than collateral from the project-references work.

`sourcingRoutes` was mounted twice — at `/sourcing` and at `/component-sourcing` — so the
frontend could migrate on its own release. Its own comment said to remove the alias once the
frontend confirmed it had switched. It has: every sourcing URL in the frontend is built from
`/sourcing`, and the old path is called nowhere.

Removed from **three** route trees (customer, vendor, platform), plus two things that would
otherwise have been left behind:

- **Swagger was registering it as a real endpoint.** `sourcing.docs.ts` generates each path
  once per mounted segment, so `/component-sourcing` was documented (marked deprecated).
  Left alone, the spec would advertise endpoints that now 404. `SOURCING_SEGMENTS` is now
  `['sourcing']` and the `deprecated` flag went with it.
- **13 stale entries** in the informational route map named alias paths. The permission
  validator does not check those, so they would have sat there pointing at nothing.

### What changed, for review

| File | Change |
|---|---|
| `src/routes/customer/index.ts` | mount removed; comment rewritten |
| `src/routes/vendor/index.ts` | mount removed; comment rewritten |
| `src/routes/platform/index.ts` | mount removed; comment rewritten |
| `src/features/sourcing/sourcing.docs.ts` | `SOURCING_SEGMENTS` → `['sourcing']`; the now-dead `deprecated` flag dropped (net −11 lines) |
| `src/features/permissions/permissions.constants.ts` | 13 stale route-map entries naming alias paths |

Nothing else. The routes, their handlers, their guards and their behaviour are untouched —
this removes a second URL that reached the same code.

### How it was checked

1. **The frontend calls it nowhere.** Every sourcing URL there is built from `/sourcing`
   (8 in the customer API constants). The ~20 other `component-sourcing` hits are prose
   comments or a vendor-service-category chip key — none is a path.
2. **The OpenAPI document was rebuilt** afterwards: zero `component-sourcing` paths.
3. **`validate:permissions` findings unchanged** at 28 before and after, so dropping the
   route-map entries broke nothing it checks.

Comments that mention component sourcing as a *concept* are untouched — that is still what
the feature is called. Only the second URL is gone.

---
## 9. What this does not touch

The value of the design is in what it leaves alone:

- **`project_links`** — no new columns, no new rows, no changed constraints, no view.
- **`rfq_recipients`** — no new index. That was only ever needed for an RFQ-end foreign key.
- **The copy endpoint** (`src/features/project-copy/`) — unchanged.
- **Quote mirroring** — `findCopyOrigin` in fab and assembly, and sourcing's `origin_line_id`
  path, are all unchanged and unexamined by this feature.
- **`PATCH /{service}/projects/:projectId`** — see §10.
- **The project detail read** — not widened.
- **Anything on the vendor tree.**

An earlier draft of this plan needed a database view, a seven-reader migration, a backfill of 146
live rows and a hard test of quote forwarding. This one needs none of them.

---

## 10. Why not fold create/delete into the project PATCH

`PATCH /projects/:projectId` already exists on each service, and its own route comment settled this
question for the same shape of thing:

> *Files are not edited here: a BOM is added through the upload endpoint and removed through the
> upload delete, which takes its line items with it.*

An attached collection is managed by its own endpoints. References are that, and four things
follow:

1. **Replace-or-delta is a bad choice.** Sending the whole array means a stale client silently
   wipes a reference added from another tab — a lost update on data whose entire purpose is to be
   added to incrementally. Sending a delta inside the body is `POST` and `DELETE` reinvented, with
   worse ergonomics and no status codes.
2. **It would be four implementations.** PATCH is per-service; a standalone route serves all four,
   because a reference does not care what kind of project sits on either end.
3. **The natural answers do not fit.** `409` with the row that already exists, `404` on a project
   the caller does not own, and a per-row `created_by_membership_id` are all natural on
   `POST`/`DELETE`, and awkward smuggled into a call that is also editing a name.
4. **The permissions differ in kind.** PATCH is guarded per service (`SOURCING_PROJECT.CREATE` and
   its siblings). Referencing is one rule across every project kind.

---

## 11. Decisions

### Settled

1. **A new table; `project_links` untouched** (§2).
2. **Project-to-project only.** No RFQ target, no vendor API, no automation flag (§1).
3. **`note` is kept.** Cheap now; a second migration later is not.
4. **Many-to-many, but one link per pair.** The reverse is a repeat, not a second fact, and
   is refused by a unique index over the normalised pair (§4).
5. **Both ends are returned; one end is rendered** (§4, §6). The API is unchanged — the tab
   filters. What the other end is for is the picker's locked rows.
6. **The write permission is derived** by `sync:permissions`, not hand-written (§7).
7. **Migrations are applied before merge**, per CLAUDE.md §4 — not from a branch that may be
   dropped.
8. **The `/component-sourcing` route alias is removed** (§8a). Unrelated to this feature,
   agreed separately, and in this branch because it was done in the same sitting.
9. **No linking at project-create time** (§8). Built on both sides, then removed from both
   before merge: at create time there is no project to stand on, so `references` /
   `referenced_by` have nothing to anchor them. The tab is the only way a link is made.

### Still open

Nothing blocking. The last judgement call — whether the tab shows a project's own references and
those pointing at it as one list or two groups — is settled as **one list**: the same table as
every other list in the app, with which end made the link as a column rather than as two titled
groups. Decided on the screen rather than on paper, which is the right way round for this one.

---

## 12. Build checklist

Backend first, then frontend. Every step is additive — there is no reader to migrate and no live
behaviour to regress.

### Phase 1 — the table ✅ done

- [x] `npm run db:status` before generating. It reports **212 applied rows against 190
      journal entries**, nine migrations committed without a meta snapshot, and an explicit
      error that anything stamped before **2026-10-24T09:42:46Z** will be skipped without a
      word. `0189` was stamped 2026-10-26, clear of that at the time — see Phase 5 for what
      happened to that clearance two days later.
- [x] `projectReferences` added, in its own file `src/db/schema/project-references.ts`.
- [x] `npm run db:generate -- --name add-project-references` → `0189`, later regenerated
      twice and now **`0191`**. See Phase 5: the number and the timestamp both moved
      under it, and each time the fix was to regenerate rather than rename.
- [x] Read the generated SQL. Both composite FKs target `projects (id, org_id)`, which
      already carries `uq_projects_id_org`, so there is no ordering problem: the table, its
      CHECK, both FKs and both indexes are one self-contained migration.
- [x] Commit `*.sql`, `meta/0191_snapshot.json` and `meta/_journal.json` together.
- [x] Not applied while the branch was in flight. Applied at merge time, per §11.7 — and
      the wait is exactly what made the timestamp go stale. See Phase 5.

> An earlier attempt at this phase was reverted. It had an RFQ end, which needed a unique
> index on `rfq_recipients (id, vendor_org_id)` for its foreign key — and a single generate
> emitted that index *after* the key depending on it, which Postgres rejects. Dropping the
> RFQ end removed the index, the ordering problem and the second migration together.

### Phase 2 — the feature module ✅ done

- [x] Built bottom-up: `.schema.ts` → `.repository.ts` → `.dto.ts` → `.service.ts` →
      `.controller.ts` → `.routes.ts` → `.docs.ts` → `index.ts`. No separate `.types.ts`:
      every response type is a `z.infer` of a schema already in `.schema.ts`, so a second
      file would only re-export them.
- [x] Mounted at `/projects/:projectId/references` **before** `/projects` (§7).
- [x] Registered in `src/docs/openapi.ts`.
- [x] Routes written **ungated**, then `npm run sync:permissions -- --no-db` derived the
      keys and inserted the gates (§7). Database seeding waits for merge.
- [x] `npm run typecheck` passes. `/docs` verified by building the OpenAPI document
      directly: two paths, three operations — `GET`+`POST` on the collection, `DELETE` on
      `/{referenceId}`.

**Not yet built:** nothing in this phase. The repository exposes `findProjectSummaries`
as its own read rather than joining four detail tables twice — a project's name lives on
its per-kind table, and the list has two ends to name, so eight aliased joins would have
bought one round trip at the cost of a query nobody can read.

### Phase 3 — linking at create time ❌ built, then removed

Built in full, then taken out before merge — see §8 for the reasoning. Recorded rather than
deleted because the next person to have the idea should find out that it was tried and why it
lost, not re-derive it.

- [x] Optional `referencedProjectId` on all four create schemas. Fab needed **one** line, not
      six: its request is a discriminated union of six substrate arms that all spread
      `commonProjectFields`, which is where a field unrelated to board material belongs.
- [x] ~~inside its existing transaction~~ — **there was no such transaction.** Each create
      service delegates to a repository that opens its own, so the service held none to join.
      The target was validated **before** anything was written instead, which turned the only
      realistic failure into a 404 rather than a project you did not ask for.
- [x] Adding the dependency surfaced **seven** composition roots, not four — the four
      controllers plus three in `projects.detail.ts`, where each service is rebuilt for detail
      reads. Those paths never create projects, so the dep was unused there.
- [x] **Removed.** The field, the `references` dependency on four services, all seven
      composition roots, `referencedProjectIdField`, and `assertTargetOwned` — whose only
      callers were those create paths. `addReference` checks both ends itself, so the guard
      went with them and nothing was lost. Typecheck clean; `/docs.json` rebuilt and the field
      appears once, in `CreateProjectReference`.

### Phase 4 — frontend ✅ done

- [x] `PROJECT_TABS.references` added — value `linked-projects` — before the tab bar, so a
      deep link cannot silently fall back to Summary.
- [x] API types, endpoint map, service functions, a query hook and the two mutations.
- [x] The **Linked projects** tab, shaped like the Documents tab: a card with a titled bar,
      the app's standard list table full-bleed inside it.
      Columns are the project (name over its id), type, which end made the link, the note
      and when; the row opens the project it names.
- [x] The bar counts — "5 linked projects" — rather than repeating the tab's own name, and
      holds `Link a project` on the right where the Documents card keeps its controls. No
      blurb: what a link *is* belongs in the picker, where someone is about to make one.
- [x] **Not paged.** A local pager was built and then removed: `GET .../references` takes no
      `limit` or `offset` and returns every link in one response, so a pager could only slice
      what was already in memory — a control implying there is more to fetch when there is not.
      It comes back only if the endpoint learns to page.
- [x] The picker's search is debounced at 300ms, the delay the other searched lists use. It
      hits `GET /projects` on the server, so without it a six-letter project name is six round
      trips, five of them for a prefix nobody wanted the results of.
- [x] Unlink is confirmed. A link carries nothing, so the gate is against the **misclick** —
      the button sits at the end of a row that is itself clickable — and the copy says how
      small the undo is rather than implying something is at stake.
- [x] **One direction on screen** (§4). The table renders only the links the open project made;
      the other end is filtered out in the component. Frontend only — the response is unchanged,
      because the picker still reads what the table drops.
- [x] A linked project opens in a **new tab**. The reader is standing on one end of a link and
      following it to the other; taking this tab with them would lose the list they are working
      through, and the two are usually wanted side by side. The name is a real `<a>` as well as
      the row being clickable, so it reaches the keyboard and obeys ctrl/middle-click.
- [x] Its own empty state inside the card — an empty tab is the ordinary state for most
      projects, not a problem, so it is a quiet panel rather than a Callout. The button
      stays in the bar there, since an empty tab is exactly where the first link is made.
- [x] Inserted third in `QUOTATION_TABS`, and rendered by the sourcing detail page.
- [x] Picker reuses `GET /projects` — **no new read**.
- [x] ~~Already-linked projects are filtered out~~ — they are shown **locked** instead, with the
      reason on the row (§6). Hiding them answered the wrong question: someone who knows a
      project exists and cannot find it learns nothing from its absence. "Linked from that
      project" is the label that matters, naming a link that appears nowhere else in the tab.
- [x] `tsc --noEmit` and eslint clean.
- [x] Mounted on **sourcing, assembly and fabrication**. Each page derives its allowed
      `?tab=` values from its own tab array, so adding the tab to the array authorises the
      route as well — assembly briefly had the tab in its bar with no branch to render,
      because it shares `QUOTATION_TABS` with sourcing.
- [ ] **Box build is deliberately excluded.** Its dashboard runs its own vocabulary —
      Overview, Vendor Review, Vendor Quotes, PO & PI — rather than the project tab row, so a
      fifth tab there is a product decision, not wiring. Revisit if it is wanted.
- [x] ~~the optional `referencedProjectId` field on the create forms~~ — **dropped**, and
      dropped from the backend with it (§8). The tab is the only way a link is made.

Found while regenerating the permission constants: the frontend gated mechanical quote
forwarding on `MECHANICAL_QUOTE_FORWARD`, a key the backend has never defined — for
`mechanical_sourcing`, a `VendorQuoteKind` arm the backend never sends either. Two dead
things propping each other up; the regeneration dropped the key and turned it into a
compile error. Repointed at `SOURCING_QUOTE_FORWARD` with the finding written down.
Removing the dead kind is its own cleanup, not this branch.

### Phase 5 — at merge

- [x] ~~No renumbering needed~~ — **PR #95 merged first.** It took `0189`
      (`add-content-hash-to-documents`) and `0190` (`drop-po-pi-document-hashes`), so `main`
      was merged in and ours was regenerated on top as **`0191`**. Regenerated, not renamed:
      a rename leaves the journal `when` untouched, and the `when` is what Drizzle compares.
      The regenerate diffed against `0190`'s snapshot and emitted only our table, so the
      snapshot chain is intact.
- [x] `npm run db:migrate` (as `0189`), then verify **against the database** — table, both
      composite FKs, the `project_references_not_self` CHECK, `uq_project_references_pair`
      and both lookup indexes all present.
- [x] **Re-applied as `0191`.** The `0189` apply had already created `project_references`,
      so `0191` would have failed on `CREATE TABLE` — and migrations run on boot, so it
      would have failed for whoever started the app next, not just here. The table was
      dropped (21 test links discarded, deliberately) and `0191` applied clean:
      `applied: 1`, total 216, and the table re-verified against the database.
- [ ] One piece of harmless residue: the applied row for the old `0189_add-project-
      references` is still in `drizzle.__drizzle_migrations`, naming a tag the journal no
      longer has. Left alone — it is one more of the 23 applied rows this database already
      carries beyond the journal, and removing it is DB surgery with nothing to gain.
- [ ] Click through: create a reference, confirm it appears on the project that made it and
      NOT as a row on the other one, confirm the other one shows it locked in the picker as
      "Linked from that project", unlink it, and try referencing a project you do not own

#### Twice regenerated: once for the timestamp, once for the number

Held back for two days per §11.7, `0189` was stamped **2026-10-26T13:46Z**. Overnight two
teammates applied migrations against the shared database, moving the newest applied row to
**2026-10-27T00:48Z**. Drizzle applies a migration only when its `when` beats that row, so
ours no longer qualified:

```
db:status  →  newestJournalEntry: 0189_add-project-references (2026-10-26T13:46:50.878Z)
              highWaterMark:      2026-10-27T06:18:12.820Z     ← the same instant, +05:30
db:migrate →  INFO: No migrations to apply     total: 214
```

`No migrations to apply` is not a no-op report here — it is the skip, worded as success.
Querying `to_regclass('public.project_references')` returned null: the table was not there.

**Fixed by regenerating, not by renaming.** Editing `when` is forbidden (CLAUDE.md §4) and
renaming the file would have left the journal's timestamp untouched anyway — the `when` is
what Drizzle compares, not the filename. So the `.sql` and its snapshot were deleted, the
journal restored, and `db:generate` re-run against the unchanged schema: byte-identical SQL,
stamped `2026-10-27T08:18:55Z`. Then `applied: 1`, and the table verified present.

Then **PR #95 merged first** and took `0189` and `0190` outright, so `main` was merged in,
ours was deleted again and regenerated as `0191`. Same procedure, second cause: the first
regenerate moved the timestamp, the second moved the number. Neither was a rename.

The lesson is narrower than "apply early": §11.7 is still right, because applying from a
branch that gets dropped is the worse failure. What this adds is that **a migration held back
has a shelf life on a shared database** — re-run `db:status` immediately before applying, and
treat `No migrations to apply` on a branch that definitely has one as a skip until the
database says otherwise.

---

## References

- `src/db/schema/projects.ts` — `project_links`, and the composite-FK pattern this table reuses.
- `src/features/project-copy/` — the Elecbits copy path, untouched by this.
- `src/features/fab/fab.quote.service.ts` — `mirrorForwardedOffer`, the live behaviour §2 is
  about keeping clear of.
- `src/routes/customer/index.ts` — the mount-order comment §7 refers to.
- `src/scripts/sync-route-permissions.ts` — how the write permission is derived (§7).
- `sub-projects-and-box-build-scope` — the sub-project / box build split work this does **not**
  replace. Kept outside this repo as a working note.
