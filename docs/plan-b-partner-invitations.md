# Plan B — Portal-Neutral, Org-Neutral Partner Invitations

Implementation plan for reworking customer↔vendor connection into a single, direction-
agnostic **partner-invitation** flow. No code here — this is the design of record.

---

## 1. Goal & core model

An invite means: **"org A wants to form a customer↔vendor link with the person at email B."**

The key shift from the current implementation:

- **Do NOT resolve the invitee's orgs at invite time.** The inviter only supplies an email.
- **Do NOT create the `org_relationships` row at invite time.** It's created only when an
  **owner** of the invitee's chosen org finalizes.
- The **invitee** logs into a **neutral inbox**, sees their invites, and **selects which of
  their orgs** to connect (or creates a new one).
- **No token, no link.** Creating an invite writes one `org_invites` row and sends a plain
  notification email. The invitee reaches it by **signing in** — the inbox is keyed by their
  email — so there is no credential in the mail and no pre-login preview.
- **No "off-platform" special case.** An invitee with no membership gets one through the
  ordinary APIs (signup, `POST /{portal}/orgs`, `enable-vendor-face`/`enable-customer-face`)
  and then accepts from the inbox like anyone else. Nothing invite-specific creates orgs.

This makes every decision belong to the right party — the invitee picks their own org, the
owner finalizes — and uniformly handles: multiple identities per email, owner-vs-member,
on-platform vs off-platform, and any direction (customer→vendor, vendor→customer,
vendor→vendor, customer→customer).

Direction is encoded by **`invitee_role`** (what B's org will be):
- `invitee_role = 'vendor'` → inviter A is the customer → link `customer = A_org, vendor = B_org`.
- `invitee_role = 'customer'` → inviter A is the vendor → link `customer = B_org, vendor = A_org`.

**`invitee_role` is derived from the caller's portal, not sent by the client.** The inviter
routes are mounted per face: on the **customer** tree you're inviting a **vendor**, on the
**vendor** tree you're inviting a **customer**. So the request body is just `{ email, services? }`,
and `org_invites` needs **no separate portal column** — `invitee_role` already encodes it (and the
inviter's side is the opposite). Only the *invitee's* side is neutral, because when they open their
inbox they may connect through any of their faces.

---

## 2. `org_invites` schema — evolve, don't replace

Keep the table (already generically named; same concept, generalized). **Do not** create a new
table, and **do not** merge with the member-join `invitations` table — those stay separate.

### 2.1 Kept as-is
| Column | Purpose |
|---|---|
| `id` | PK |
| `inviter_org_id` | A's org (initiator) |
| `invited_by_membership_id` | which of A's members sent it |
| `email` | B's contact (lowercased) |
| `invitee_role` (`customer \| vendor`) | B's side of the link (maps customer/vendor sides) |
| `services` (jsonb) | A's requested services, copied onto the link at accept |
| `expires_at` | invite expiry |
| `created_at`, `updated_at` | timestamps |

### 2.2 Renamed & retyped
| Old | New | Why |
|---|---|---|
| `accepted_org_id` | **`selected_org_id`** | The org B chose — it may be set *before* the link exists (member path), so "accepted" is wrong. |
| `status` enum type `invitation_status` | new **`org_invite_status`** | Needs `org_selected` + `rejected`, which `invitation_status` (shared with the member-join `invitations` table) lacks. |

`accepted_at` is **kept unchanged** (we did *not* rename it to `finalized_at`) — it marks when an
owner finalized the invite and the link was created; null until `accepted`. One column, one job:
no separate "finalized" concept.

### 2.3 Added
| Column | Purpose |
|---|---|
| **`accepted_by_membership_id`** (uuid, nullable, FK memberships `set null`) | Which membership finalized the invite into a relationship — always an **owner** of `selected_org_id` (a member selecting doesn't finalize; an owner both selects and finalizes). Set at `accepted`; lets the invitee side show who accepted. |
| **`org_relationship_id`** (uuid, nullable, FK org_relationships `set null`) | The link this invite produced — ties an accepted invite to its `org_relationships` row. Set at `accepted`. |

> **Deliberately not stored:** which *member* forwarded an invite, and a separate `selected_at`.
> The `org_selected` **status** + `selected_org_id` are enough to route the invite to that org's
> owners; the selecting member and time aren't tracked (fall back to `updated_at`). Only the
> finalizing **owner** is recorded, via `accepted_by_membership_id`. Distinguish a member-forward
> from an owner-direct accept by the path taken (`pending → org_selected → accepted` vs
> `pending → accepted`), not by a stored "forwarded by" pointer.

### 2.4 Removed
- **`token_hash`** — dropped in `0046`. There is no link, so there is no credential to hash.
  Removing it (rather than leaving it unused) was forced anyway: the column was
  `NOT NULL UNIQUE`, so nothing could insert without inventing a token.
- `accepted_org_id` is **renamed** (to `selected_org_id`), and `accepted_at` is **kept**.
- The **`invitation_status`** usage on this table goes away (replaced by `org_invite_status`).

### 2.5 Indexes
- Keep `idx_org_invites_inviter`, `idx_org_invites_email` (the latter now carries the inbox
  query — the invitee is found by email, since there's no token to look up).
- Keep partial-unique **one pending per `(inviter_org_id, email, invitee_role)`** — it is
  dropped and recreated around the enum-type change in the migration (see §8).
- `idx_org_invites_selected_org` for the owner's incoming query (`selected_org_id = their
  org`) — **added in `0046`**, alongside building the incoming-invites route.

---

## 3. Invite status lifecycle — new `org_invite_status` enum

```
pending        → invite sent; invitee hasn't acted
org_selected   → a MEMBER picked an org; awaiting that org's OWNER to finalize (only 2-step case)
accepted       → an owner finalized; org_relationships row created, live ('active')
rejected       → invitee declined
revoked        → inviter cancelled
(expired)      → derived from expires_at
```

Transitions:
- `pending → accepted` — invitee is an **owner** (of a selected existing org, or a new org they create).
- `pending → org_selected → accepted` — invitee is a **member**; owner finalizes (or `→ rejected`).
- `pending → rejected` — invitee declines. `pending/org_selected → revoked` — inviter cancels.

---

## 4. Relationship lifecycle & the hand-off

`org_relationships` has **two** states — a link is either on, or it has been ended:

```
(created on invite accept) active → removed   (a re-accept reopens the same row)
```

- The invite ends at **`accepted`**; it creates the `org_relationships` row as **`active`**,
  with `services` copied over.
- **There is no platform approval step.** Both companies have already said yes — the inviter by
  sending, the invitee's owner by accepting — so there is nobody left to wait for, and XOR does
  not sit between two orgs that have agreed to work together. The elecbits auto-connect writes
  the same `'active'` and so stops being a special case.
- **`pending`, `pending_approval` and `rejected` are gone**, dropped from the pg enum in `0047`
  (see §8.2). They only ever modelled that gate; keeping them would leave states nothing writes
  and nothing advances. `services` still rides along for the platform to verify later, but it
  gates nothing.
- **No relationship-side approval gate either.** The org's say-so is the invite's `org_selected`
  → owner-`finalize` step. A second gate here would put two human decisions in front of one
  invite.

---

## 5. API routes — new & changed

Naming follows the existing convention (`vendor-invites`, etc.). The **inviter side stays on the
customer/vendor trees** (the face decides direction); **only the invitee side is neutral**.

### 5.1 Inviter & owner side — per portal (customer / vendor trees)
Each face has two groups: the invites this org **sends** (outgoing), and the invites where this
org was **selected** as the invitee and its owner must **finalize** (incoming, member-forwarded —
`selected_org_id = this org` & status `org_selected`). Incoming lands on the face the org is being
connected *as* (invited as a customer → customer tree; invited as a vendor → vendor tree).

**Customer tree** — the org acting as a *customer*:
| Method & path | Purpose | Status |
|---|---|---|
| `POST /customer/orgs/:orgId/vendor-invites` `{ email, services? }` | Invite a vendor (create, email B) | **Renamed** (was `POST …/vendors` addVendor) |
| `GET /customer/orgs/:orgId/vendor-invites` | List vendor invites this org **sent** | **Keep** (already exists) |
| `POST /customer/orgs/:orgId/vendor-invites/:id/revoke` | Cancel a pending one → `revoked` | **Keep** (already exists) |
| `GET /customer/orgs/:orgId/incoming-invites` | Invites where our org was selected to be a **customer**, awaiting owner | **New** |
| `POST /customer/orgs/:orgId/incoming-invites/:id/finalize` | Owner approves → creates the link → `accepted` | **New** |
| `POST /customer/orgs/:orgId/incoming-invites/:id/decline` | Owner declines → `rejected` | **New** |

**Vendor tree** — the org acting as a *vendor* (mirror):
| Method & path | Purpose | Status |
|---|---|---|
| `POST /vendor/orgs/:orgId/customer-invites` `{ email, services? }` | Invite a customer (create) | **New** |
| `GET /vendor/orgs/:orgId/customer-invites` | List customer invites this org **sent** | **New** |
| `POST /vendor/orgs/:orgId/customer-invites/:id/revoke` | Cancel a pending one → `revoked` | **New** |
| `GET /vendor/orgs/:orgId/incoming-invites` | Invites where our org was selected to be a **vendor**, awaiting owner | **New** |
| `POST /vendor/orgs/:orgId/incoming-invites/:id/finalize` | Owner approves → creates the link → `accepted` | **New** |
| `POST /vendor/orgs/:orgId/incoming-invites/:id/decline` | Owner declines → `rejected` | **New** |

### 5.2 Invitee side — neutral tree (`/invites`)
Every route here is **authenticated**; none is public, because there is no token to
authenticate with. Mounted on `routes/neutral/` beside `/mfa` — the invitee may connect
through any of their faces, so binding a portal would be arbitrary.

| Method & path | Purpose | Status |
|---|---|---|
| `GET /invites` (auth, neutral) | **The inbox** — all pending invites for the logged-in user's email | **New** |
| `POST /invites/:id/accept` `{ orgId }` | Accept through one of the caller's orgs — owner → link, member → forward | **New** |
| `POST /invites/:id/reject` | Decline an invite → `rejected` | **New** |

`accept` takes an **existing** `orgId` only. "I have no org yet" is not a case this route
handles: the invitee creates one first via `POST /{portal}/orgs` (they're its owner, so the
accept then finalizes in one step) or `enable-vendor-face`/`enable-customer-face` on an org
they already own, and comes back to the inbox.

### 5.3 Relationship / list side (customer + vendor) — mostly unchanged
| Method & path | Purpose | Status |
|---|---|---|
| `GET /customer/orgs/:orgId/vendors` | Customer's vendor list (`org_relationships`) | **Keep** |
| `POST /customer/orgs/:orgId/vendors/:id/remove` | Soft-delete a link → `removed` | **Keep** |
| `GET /vendor/orgs/:orgId/customers` | Vendor's customer list (reverse view) | **New** — ships with this change, since the vendor tree now sends invites too |

### 5.4 Platform — dropped
There is no platform gate on a relationship, so the approve/reject routes this section once
planned are **not built and not needed**. A link is live the moment its invite is accepted.

---

## 6. Renamed & removed under Plan B

### 6.1 Renamed / moved routes — and why
| Current | Plan B | Why |
|---|---|---|
| `POST /customer/orgs/:orgId/vendors` (addVendor) | `POST /customer/orgs/:orgId/vendor-invites` | It now *always* creates an invite (no direct link), so it belongs with the other `vendor-invites` verbs; `/vendors` is left as the **relationship** resource (list + remove) only. |
| `GET /vendor/invites/:token` (onboarding preview) | — **deleted** | No token means no pre-login preview. The invitee signs in and reads `GET /invites`. |
| `POST /vendor/invites/:token/signup` | — **deleted** | Signup is signup (`POST /{portal}/auth/signup`); it has no business also creating an org and a relationship. The invite is accepted afterwards, from the inbox. |
| onboarding "accept" (create org + link) | `POST /invites/:id/accept` | Folded into the neutral accept, which picks an **existing** org; creating one is a separate, ordinary call first. |

### 6.2 Kept with the *same* name (no change)
- `GET /customer/orgs/:orgId/vendor-invites` and `.../:id/revoke` — the sent-list and revoke already
  use this naming; they stay. (Their **repo queries** change: they read the generalized `org_invites`.)
- `GET /customer/orgs/:orgId/vendors` and `.../:id/remove` — the vendor **relationship** list/remove.

### 6.3 Removed routes — and why
| Removed | Why |
|---|---|
| `POST /customer/orgs/:orgId/vendors` **as a create route** | Creation moves to `/vendor-invites`; `/vendors` is only the relationship list + remove now. |
| The `ambiguous` / `vendorOrgId`-disambiguation behaviour of addVendor | The adder no longer resolves the invitee's orgs — the invitee picks, so there are no candidates to disambiguate. |
| The `linked` (direct-link) outcome of addVendor | No relationship is created at add time; it's always an invite until accept. |
| `GET /vendor/invites/:token` + `POST /vendor/invites/:token/signup` (`vendorOnboardingRoutes`) | The whole token/off-platform onboarding path. See §6.1. |

### 6.4 Removed code / logic — and why
- **`findVendorOrgsByEmail`** — resolution at add time is gone; the invitee resolves their own org.
- **addVendor service branches** — `linked / invited / ambiguous`, `vendorOrgId` disambiguation,
  self-link guard, reactivate-on-add → replaced by a simple "create invite".
- **`hashToken`, `findInviteByTokenHash`** — nothing to hash or look up without a token.
- **`onboardVendorFromInvite`, `findOrgBySlug`** — the invite no longer creates orgs or users;
  `POST /{portal}/orgs` and signup already do that, and this was a second, divergent copy.
- **`previewOnboardingInvite`, `onboardingSignup`** — the routes they served are gone (§6.1).
- **Schemas** — `addVendorSchema`, `addVendorResultSchema`, `vendorCandidateSchema` (candidates),
  `orgInvitePreviewSchema`, `onboardingSignupResultSchema`, `orgInviteSummarySchema` — plus every
  matching `registerPath` in the docs module.
- **Direct relationship writes at add time** — `insertPendingRelationship` /
  `reactivatePendingRelationship` as called by addVendor; the relationship is created only at
  **accept/finalize** now, so this moves there (and the add-time "23505 already-added" race handling
  goes away). The accept path writes `'active'`.
- **`inviteeRole` in the request body** — derived from the caller's portal instead (§1).
- **`relationship_status = 'pending'`** — no longer written, but the value and its listability are
  kept; only the default changed (§4, §9.3).

### 6.5 Concepts that survive but move
- Sent-invites list + revoke → **kept**, same route name, now reading generalized `org_invites`
  with `invitee_role` parameterized by the mounting tree rather than hardcoded to `'vendor'`.
- Services on the invite + carry-over to the relationship → **kept**.
- Invite **expiry** → **kept** (`expires_at`); it just isn't a link that expires any more.
- The **invite email** → **kept**, but it is a notification, not an action: who invited them,
  as what, and a bare `${env.appUrl}` for navigation. No token, so nothing in the mail grants
  anything — which is also why a leaked forward is harmless.

### 6.6 Module layout — `org-invites` splits from `relationships`
Invites are now their own resource with their own neutral tree, so they get their own feature
directory rather than swelling `relationships/`:

- **`src/features/org-invites/`** — create / sent-list / revoke, the neutral inbox, accept,
  reject, and the owner's incoming + finalize / decline. Owns the accept transaction, which
  writes **both** `org_invites` and `org_relationships`.
- **`src/features/relationships/`** — the `org_relationships` resource only: the vendor list,
  the mirrored customer list, and remove.

One feature writing another's table is deliberate and stays in *one* repository function: the
invite→link hand-off must be atomic, so splitting it across two repos to respect a boundary
would buy nothing and cost the transaction.

---

## 7. What stays completely unchanged
- **Member-join invitations** (`invitations` table + `/…/invitations` routes) — a *different*
  system (join an org as a member). Untouched.
- **`org_relationships`** table and `services`. (Its *status enum* did change — §4.)
- **elecbits auto-connect** at customer signup (special-case direct `active` link, not an invite).
- Members roster, org profile, MFA, etc.

---

## 8. Migration — applied as `0045_evolve-org-invites-status-and-selection`
`org_invites` is empty in practice, so this was safe. What the migration does, in order:
1. `CREATE TYPE org_invite_status AS ENUM('pending','org_selected','accepted','rejected','revoked')`.
2. `RENAME COLUMN accepted_org_id → selected_org_id` — data-preserving (chose **rename** at the
   drizzle-kit column-conflict prompt, not drop-and-add).
3. **Drop** the partial-unique index → retype `status` to `org_invite_status` (drop default →
   `SET DATA TYPE … USING status::text::org_invite_status` → restore default `'pending'`) →
   **recreate** the index. The drop/recreate is **hand-added**: drizzle-kit can't see that retyping
   the column breaks an index whose predicate (`status = 'pending'`) was stored typed as the *old*
   enum, so the type change failed with `operator does not exist: org_invite_status =
   invitation_status`. Same class of issue that bit `0044`.
4. Add `accepted_by_membership_id`, `org_relationship_id` (+ FKs `ON DELETE set null`).
5. **Not added:** `idx_org_invites_selected_org` — deferred until the incoming-invites query is built (§2.5).

> The migrator applies all pending migrations in **one transaction**. A *fresh* `CREATE TYPE` used
> in that same transaction is fine — only `ALTER TYPE … ADD VALUE`-then-use is the trap. `accepted_at`
> is untouched (kept, not renamed). Verified against the live DB after applying.

### 8.1 `0046_drop-invite-token-and-default-pending-approval` — applied
The "no link" decision, in schema form. Four statements, no data migration needed:
1. `DROP CONSTRAINT org_invites_token_hash_unique` then `DROP COLUMN token_hash` (drizzle-kit
   emits both; the drop-column alone would have sufficed).
2. `ALTER TABLE org_relationships ALTER COLUMN status SET DEFAULT 'pending_approval'` —
   superseded by `0047`, which narrowed the enum entirely (§8.2).
3. `CREATE INDEX idx_org_invites_selected_org` — the deferred index from §2.5.

> Verified against the live DB: column gone, default set, index present, `0046` in
> `drizzle.__drizzle_migrations`.

### 8.2 `0047_simplify-relationship-status-to-active-removed` — applied
Drops the platform gate from the schema: `relationship_status` is recreated as
`('active','removed')` and the column default becomes `'active'`.

**Hand-ordered, not as drizzle-kit emitted it.** The generated form set an enum-typed DEFAULT
while the column was still `text`, and never dropped the pre-existing
`'pending_approval'::relationship_status` default before the retype. The order that always
works, and what the file now contains:

1. `ALTER COLUMN status DROP DEFAULT`
2. `ALTER COLUMN status SET DATA TYPE text USING status::text`
3. `DROP TYPE relationship_status` (safe — `org_relationships` is its only user)
4. `CREATE TYPE relationship_status AS ENUM('active','removed')`
5. `ALTER COLUMN status SET DATA TYPE relationship_status USING …`
6. `ALTER COLUMN status SET DEFAULT 'active'`

Safe because every existing row was already `'active'` (6 elecbits auto-connects) and
`org_invites` was empty — checked before generating.

> Verified against the live DB: enum is exactly `('active','removed')`, all 6 rows intact.

---

## 9. Decisions — locked
1. **Always invite**, even when the invitee already has a matching org — **yes**. Consistency, and
   the invitee consents + picks. One extra step for the on-platform case, and it's the step that
   makes on-platform and off-platform the same flow.
2. **Keep the member→owner forward** (`org_selected` + `finalize`/`decline`) — **yes**. The invite is
   addressed to a *person*, so the person decides which org (or whether to make a new one) and the
   org's **owner** confirms the company is willing. Two different questions, two different people.
   This is also the *only* org-side gate: none is added on the relationship (§4).
3. **`relationship_status`** — **narrowed to `('active','removed')`** (`0047`), superseding the
   earlier "keep `pending` for a future direct-add" call. With no platform gate there is no
   in-between state to model: a link is either on or ended. The `status` query filter on the
   partner lists went with it — its only possible value was the one the list already returns.
4. **`invitee_role` naming** — keep as-is (encodes B's side; maps customer/vendor cleanly).
5. **Inbox identity** — keyed by the logged-in user's **email**, independent of org/portal.
6. **Vendor-side accept/reject of relationships** — **redundant, not built.** Accepting the
   invite *is* that acceptance, and the link goes straight to `'active'`.
7. **Both trees ship together.** Because `invitee_role` comes from the mounting tree, the vendor's
   `customer-invites` are the same *controller* behind a mirrored route file — so there's no
   cheaper "customer only" version to ship first. `GET /vendor/orgs/:orgId/customers` comes with
   it. Routes are split per tree (`org-invites.routes.ts`, `org-invites.vendor.routes.ts`,
   `org-invites.neutral.routes.ts`) following the existing `*.vendor.routes.ts` convention, so
   each front door's surface reads on its own and the trees can diverge without a handler
   learning about portals.
8. **The email carries a bare `${env.appUrl}`**, not a deep link with an id. It's navigation, not
   a credential; the invitee still has to sign in and open their inbox.
9. **Re-inviting an email** revokes any invite still outstanding to it, including one a member had
   routed to their org (`org_selected`) — the newest ask replaces the old one rather than leaving
   two live invites for the same pair in front of two different people. An already **accepted**
   invite is deliberately not a blocker: the same person may be connecting a second org they own,
   and "already connected" can only be judged at accept, once the org is known.

---

## 10. Build order
1. ~~Migrate `org_invites` — status enum + selection columns (§8).~~ **Done** — `0045`.
2. ~~Drop `token_hash`, flip the relationship default, add the selected-org index (§8.1).~~
   **Done** — `0046`.
3. ~~Split `src/features/org-invites/` out of `relationships/` (§6.6); move sent-list + revoke
   across and parameterize `invitee_role` by the mounting tree.~~ **Done.**
4. ~~Create-invite on both trees + the notification email (no token).~~ **Done** — the same
   router serves `/customer/orgs/:orgId/vendor-invites` and `/vendor/orgs/:orgId/customer-invites`.
5. ~~Neutral inbox (`GET /invites`) + `reject`.~~ **Done** — mounted on `routes/neutral/`
   beside `/mfa`; each entry carries `eligibleOrgs` so the picker needs no portal round trip.
6. ~~Accept — owner-direct (`pending → accepted`, creates the link `active`) and member
   (`pending → org_selected`).~~ **Done.**
7. ~~Owner incoming + finalize/decline on both trees, sharing the accept transaction.~~
   **Done** — `repo.acceptInvite` is the single transaction both paths call.
8. ~~`GET /vendor/orgs/:orgId/customers` (the mirrored relationship list).~~ **Done** — one
   `listPartners({ orgId, partnerSide })` query read from either end, not a mirrored copy.
9. ~~Delete addVendor, the token/onboarding routes, and the dead schemas + docs entries (§6).~~
   **Done** — pulled forward: dropping `token_hash` made the token path uncompilable, and
   addVendor was the last caller of the invite code being moved out.

Every step ended with the feature's `*.docs.ts` registered — an endpoint that isn't in
`/docs.json` isn't done (CLAUDE.md §14). All 16 documented path keys are live.

**Still open:**
- No `audit_log` rows are written: the table doesn't exist yet. When it does, the accept
  transaction in `org-invites.repository.ts` is where the invite→link hand-off should record it.

(The platform approve/reject step once listed here is gone — see §5.4.)
