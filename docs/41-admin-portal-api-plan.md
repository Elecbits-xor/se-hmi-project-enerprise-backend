# 41 · The admin portal — design and build plan

**Decision: admin is a FOURTH PORTAL — `/api/v1/admin`, with its own face on `memberships`.**

**Who this is for:** anyone building the admin console, on either side of the wire.

**The short version:**

1. **An admin membership lives in the org being administered**, not in the org doing the
   administering. That single choice is what makes everything else fall out cleanly.
2. **`loadMembership` does not change.** With the membership in the target org, the existing
   gate already resolves it — 159 call sites across 56 route files stay as they are.
3. **The admin gets a real front door**, `/api/v1/admin/auth/login`, and the portal check that
   already exists (`portals.includes(portalType)`) starts working for it with no new code.
4. **278 org-scoped endpoints and 59 repositories are reusable as-is.** The admin tree mounts
   existing routers; it does not get its own copies of services or repositories.
5. **The real cost is five things**: a pg enum migration, a permission catalogue for the new
   face, an explicit rule for `documents`, a provisioning flow, and ~36 mount decisions.

---

## 1 · The decision, and what it is for

GHP is a manufacturer that both buys and sells. Its admins need to:

- see all of **their** customers and vendors,
- create and run projects **for those customers**,
- split a customer's project across several vendors,
- do all of it without being XOR staff.

The last point rules out `/platform`, which is cross-tenant god-mode over **every** org on the
platform. This admin manages **its own** counterparties, and nobody else's.

### Why a fourth portal rather than a role or a flag

Three alternatives were considered and rejected:

| Alternative | Why not |
|---|---|
| **A UI face over the existing trees** (admin signs in through `/customer`, console merges both) | Does not solve the real requirement. The admin must act inside the *customer's* org, and a face of the app grants nothing there. It also picks its login endpoint by array position, which is what made the separation feel wrong. |
| **A customer-face membership in each managed org** | Works with zero code, but GHP's people become indistinguishable from the customer's own staff — in the member list, in permissions, in attribution. And `memberships_one_owner_uq` is per `(org, face)`, so making GHP an owner **displaces** the customer's real owner. |
| **A fallback inside `loadMembership`** | 164 write endpoints open across every related org in one commit, with no per-feature opt-in. Worse, the attribution columns reference `memberships.id` with no composite tying them to the row's org — so a write in the customer's org stamped with a GHP membership is **accepted silently**. There is no row-level security to catch it (0 policies; verified against the live database). |

A fourth portal avoids all three, because it answers the question the others dodge: *in what
capacity is this person acting inside this org?* The codebase already left the door open for the
answer — `ORG_FACES` is written out by hand rather than derived, with the comment:

> *"A NEW portal is deliberately not an org face until someone says so."*

This document is someone saying so.

---

## 2 · The model

**An `admin` membership is a row in `memberships` with `portal_type = 'admin'`, in the org being
administered.**

```
GHP's admin (one human) holds:

  memberships(user, org = GHP,  portal = 'admin')    ← administers its own org
  memberships(user, org = Acme, portal = 'admin')    ← administers a managed customer
  memberships(user, org = GHP,  portal = 'vendor')   ← their day job, unchanged
```

Everything follows from this:

- **`/api/v1/admin/orgs/:orgId/...` is uniform.** `:orgId` is GHP for its own screens and Acme
  for a managed customer's. One shape, no special case.
- **`loadMembership` is unchanged.** `portalOf(req)` is `'admin'`, the row exists in the target
  org, the gate resolves it. The membership comes from the database, never the token — the same
  invariant as the other three portals.
- **`GET /api/v1/admin/me` is the console's home screen**: every org this person administers.
- **Revocation is deleting rows.** "Cut GHP off from Acme" is one `DELETE`, not an audit of who
  was quietly added to a member list.
- **No owner contention.** `memberships_one_owner_uq` is per `(org_id, portal_type)`, so the
  admin face has its own owner and Acme keeps its customer-face owner.
- **Attribution stays true.** A row written in Acme carries a membership that genuinely belongs
  to Acme. Nothing points across orgs.

### What it is NOT

- **Not god-mode.** An admin reaches exactly the orgs it holds a row in — nothing like
  `/platform`, which reaches every org by holding one membership anywhere.
- **Not a free pass.** The admin face gets its own permission catalogue. "Holds the admin face"
  is *not* the capability, unlike the platform tree where it deliberately is.
- **Not self-serve.** `signup` must not be mounted on the admin tree, for the same reason it is
  absent from `/platform`: `signup` takes its portal from `portalOf(req)`, so mounting it would
  let anyone reaching the prefix mint themselves an admin face. Admin memberships are
  provisioned (§5).

---

## 3 · Login — the question this answers

The earlier plan had admin borrowing a portal: sign in at `/customer/auth/login` because it
sorts first in `PORTAL_OPTIONS`. That was never satisfying, and the objection was correct — the
same logical act hit a different endpoint depending on the org, and the admin was the one face
with no door of its own.

A fourth portal removes the problem rather than working around it:

```
POST /api/v1/admin/auth/login     { email, password }  ->  200 AuthTokens
```

It needs **no new logic**. `auth.service.login` already does:

```ts
const portals = await repo.findPortalTypesByEmail(input.email);
if (!portals.includes(portalType)) {
  throw createError(403, `This account has no ${portalType} access`);
}
```

With `admin` a real portal, that check means "this account administers nothing" and returns a
clean 403. The tree mounts a narrowed router like `/platform` does — **auth without `signup` and
`confirm`**.

Login stays per-portal for the reason it always did: `portalOf(req)` comes from the route table,
never from the client. Nothing moves to the neutral tree; `POST /api/v1/auth/email-lookup`
already answers "which doors does this address open", and it will now answer `admin` too.

---

## 4 · What is reusable, measured

Counted from the route table, not estimated:

| | Count |
|---|---|
| Customer tree endpoints | 235 |
| Vendor tree endpoints | 178 |
| Identical on both (same router object, mounted twice) | 119 |
| **Distinct org-scoped endpoints the admin tree can mount** | **278** (114 reads, 164 writes) |
| Repository files reachable from those trees | **59** across 36 features |
| **Repositories needing changes** | **0** |

Repositories need no changes because they take `orgId` as an argument and scope every query by
it — they never knew which portal they served. Only 22 of 68 mention a portal at all, and those
are the ones that must: `documents` (scoped `(org_id, portal_type)`), identity/permissions/`me`
(a face *is* the row), and the quoting repos (customer side vs vendor side of one project).

**The admin tree mounts existing routers. It does not get its own controllers, services or
repositories.** If a handler needs changing to serve the admin tree, that is a signal the scope
was coming from the caller where it should have been an argument — fix that, do not fork.

### Feature coverage today

- **On both trees (24):** assembly, auth, billing, boxbuild, chat, component-sourcing,
  containers, documents, fab, facilities, inventory, invitations, me, members, orders,
  org-invites, org-terms, organizations, permissions, po-pi, relationships, rfq, stock, uploads
- **Customer tree only (11):** bom, capa, gerber, grn, inward, iqc, ncr, payments, pnp,
  projects, submissions
- **Vendor tree only (1):** vendor-profile

That middle list matters: receiving and quality (`inward`, `grn`, `iqc`, `ncr`, `capa`) are
customer-tree only. The admin tree should mount them — the tables are `org_id`-scoped with no
`portal_type`, so there is nothing to leak.

---

## 5 · What has to be built

### 5.1 The enum and the face — one migration, then the compiler

```ts
export const PORTAL_TYPES = ['customer', 'vendor', 'platform', 'admin'] as const;
export const ORG_FACES = ['customer', 'vendor', 'admin'] as const satisfies readonly PortalType[];
```

`ORG_FACES` feeds 53 narrowings across permissions, invitations, uploads and the route-permission
scripts. They are compile-checked, so the compiler produces the worklist. Generate the enum
migration with `db:generate`; never hand-write it.

### 5.2 A permission catalogue for the admin face

Permissions are seeded per face (`permission-seed.json`, `portalType` on each row) and resolved
by `resolveKeys(membershipId, portalType)`. A new face starts with **zero** permissions, so every
`checkPermission` on the admin tree fails closed until the catalogue is seeded.

Decide the key set deliberately. The lazy answer — copy the customer catalogue — gives an
external manager exactly an employee's rights, which is the thing this design exists to avoid.

### 5.3 `documents` needs an explicit face

`documents` is scoped by `(org_id, portal_type)`. An admin-face read sees **neither** the
customer's nor the vendor's files — an empty list, which is the most confusing possible failure.

**Do not widen the repository predicate.** Make the face explicit on the admin tree's document
routes, so the caller says which store it means and nothing is silently broadened. We already hit
the sharp end of this: a dispatch document uploaded to the customer endpoints was unreadable from
the vendor face ("Document not found").

### 5.4 Provisioning — how an admin membership comes to exist

The missing flow, and the one place a security decision actually lives. Minimum:

- An org with `admin_portal_enabled` can take on a managed org and have admin-face memberships
  created for its nominated people.
- The managed org's own owner can see and revoke them.
- `admin_portal_enabled` finally authorises something server-side — today it is read by the
  client and by nothing else.

### 5.5 The composition root

`src/routes/admin/index.ts`, `withPortal('admin')` first, then the feature mounts under
`/orgs/:orgId`. Each mount is the usual judgement, now with a different question: *should
somebody administering this org see this?* Mostly yes — that is the point of the face — with
`documents` the exception above.

---

## 6 · Still missing, independent of this

- **There is no general `audit_log`** — only `iqc_audit_logs`. Verified against the live
  database. CLAUDE.md §4 requires one; it does not exist. An admin face makes it matter more:
  one person acting inside several companies is exactly the case where "who did this, in what
  capacity" has to be answerable. Build it before the admin tree takes writes.
- **No row-level security** (0 policies, verified). Tenant isolation is the middleware plus the
  `org_id` predicate in every repository. The database enforces *integrity* — composite FKs
  binding `child.org_id → parent.org_id`, `org_relationships_no_self_link`, one owner per face —
  but never *authorisation*. It will not catch a missing WHERE clause.
- **Production does not exist.** Work orders against a PO, lines, shifts, logged output: no
  backend counterpart. Box-build production is tied to box-build projects and their eight stages.
  This is net-new, org-scoped feature work, and it belongs on whichever faces build things — not
  on the admin tree because it is "an admin feature".
- **`project-copy` does 1:1, not 1:N.** Splitting a customer's project across several vendors
  needs: a line subset in the copy request (today it is a bodyless POST copying everything), a
  change to `project_links`' unique key (deliberately `(origin_project_id, vendor_org_id)` so a
  double-click cannot duplicate), and the `findElecbitsOrgId()` boundary replaced with the real
  one. Decide first whether a split is *N copies* or *one copy with per-line vendor assignment* —
  component sourcing already quotes per line, fab and assembly per project, so the honest answer
  is probably both.

---

## 7 · Order of work

1. **`audit_log`** (§6) — before the admin tree accepts a single write.
2. **Enum + `ORG_FACES`** (§5.1). One migration, then follow the compiler.
3. **Permission catalogue for the admin face** (§5.2) — a decision, then a seed. Settle it before
   the mounts, since it determines whether each route carries a gate.
4. **`routes/admin/index.ts` + `/admin/auth` + `/admin/me`**, read-only mounts first.
5. **Provisioning flow** (§5.4), with revocation visible to the managed org from day one.
6. **Write mounts**, feature by feature, each audited.
7. **`documents` with an explicit face** (§5.3).
8. **Then** the genuinely new things: the 1:N project split, and production.

---

## 8 · Checklist for one admin-tree mount

- [ ] Mounted an **existing** router. No new controller, service or repository.
- [ ] Asked the mount question out loud: should somebody administering this org see this?
- [ ] `withPortal('admin')` is bound by the composition root; the router itself assumes nothing.
- [ ] `loadMembership` unchanged — the membership is in the target org, so it already works.
- [ ] `checkPermission` keys exist in the admin seed, or the route is deliberately ungated and
      says why.
- [ ] Face-scoped data (`documents`) names its face explicitly rather than widening a predicate.
- [ ] Writes are transactional and leave an audit row.
- [ ] Response schemas registered in `<feature>.docs.ts`; `/docs.json` reflects the new paths.
- [ ] Router header comment states the paths, the gate, and **why this tree** — house style.
