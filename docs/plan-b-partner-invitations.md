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
| `services` (jsonb) | A's requested services (verified at platform approval) |
| `token_hash` | sha256 of the raw token — for the email link (off-platform / pre-login) |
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
- Nothing dropped outright. `accepted_org_id` is **renamed** (to `selected_org_id`), and
  `accepted_at` is **kept**.
- The **`invitation_status`** usage on this table goes away (replaced by `org_invite_status`).

### 2.5 Indexes
- Keep `idx_org_invites_inviter`, `idx_org_invites_email`.
- Keep partial-unique **one pending per `(inviter_org_id, email, invitee_role)`** — it is
  dropped and recreated around the enum-type change in the migration (see §8).
- **Pending (not yet added):** `idx_org_invites_selected_org` for the owner's incoming query
  (`selected_org_id = their org`). Add it when the incoming-invites route is built.

---

## 3. Invite status lifecycle — new `org_invite_status` enum

```
pending        → invite sent; invitee hasn't acted
org_selected   → a MEMBER picked an org; awaiting that org's OWNER to finalize (only 2-step case)
accepted       → an owner finalized; org_relationships row created (at pending_approval)
rejected       → invitee declined
revoked        → inviter cancelled
(expired)      → derived from expires_at
```

Transitions:
- `pending → accepted` — invitee is an **owner** (of a selected existing org, or a new org they create).
- `pending → org_selected → accepted` — invitee is a **member**; owner finalizes (or `→ rejected`).
- `pending → rejected` — invitee declines. `pending/org_selected → revoked` — inviter cancels.

---

## 4. Relationship lifecycle (unchanged) & the hand-off

`org_relationships` keeps its own lifecycle, gated by the platform:

```
(created on invite accept) pending_approval → active   (or → rejected)
```

- The invite ends at **`accepted`**; it creates the `org_relationships` row at
  **`pending_approval`** (the invitee accepting IS their acceptance), with `services` copied over.
- Platform approve/reject then moves it to `active`/`rejected` — **no change** to that step.
- **`relationship_status = 'pending'` likely becomes unused** (no relationship exists before
  accept). Consider reverting the column default from `'pending'` back to something explicit, or
  keeping `'pending'` only for possible future direct-add flows. *(Decision — see §9.)*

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
| Method & path | Purpose | Status |
|---|---|---|
| `GET /invites/:token` (public) | Preview an invite from the email link (pre-login) | **Renamed** (was `/vendor/invites/:token`) |
| `GET /invites` (auth, neutral) | **The inbox** — all pending invites for the logged-in user's email | **New** |
| `POST /invites/:id/accept` `{ orgId }` \| `{ newOrg }` | Accept: pick an existing org (owner→link, member→forward) or create a new org (→ link) | **Renamed** (was onboarding accept) |
| `POST /invites/:id/reject` | Decline an invite → `rejected` | **New** |
| `POST /invites/:token/signup` `{ signupSchema }` (public) | Off-platform invitee: sign up + create org + accept | **Renamed** (was `/vendor/invites/:token/signup`) |

### 5.3 Relationship / list side (customer + vendor) — mostly unchanged
| Method & path | Purpose | Status |
|---|---|---|
| `GET /customer/orgs/:orgId/vendors` | Customer's vendor list (`org_relationships`) | **Keep** |
| `POST /customer/orgs/:orgId/vendors/:id/remove` | Soft-delete a link → `removed` | **Keep** |
| `GET /vendor/orgs/:orgId/customers` | Vendor's customer list (reverse view) | **New** (was planned anyway) |

### 5.4 Platform — unchanged
| Method & path | Purpose | Status |
|---|---|---|
| `POST /platform/.../relationships/:id/approve` | `pending_approval → active` | **Keep / build** |
| `POST /platform/.../relationships/:id/reject` | `pending_approval → rejected` | **Keep / build** |

---

## 6. Renamed & removed under Plan B

### 6.1 Renamed / moved routes — and why
| Current | Plan B | Why |
|---|---|---|
| `POST /customer/orgs/:orgId/vendors` (addVendor) | `POST /customer/orgs/:orgId/vendor-invites` | It now *always* creates an invite (no direct link), so it belongs with the other `vendor-invites` verbs; `/vendors` is left as the **relationship** resource (list + remove) only. |
| `GET /vendor/invites/:token` (onboarding preview) | `GET /invites/:token` | Moves to the **neutral** tree — the invitee acts across all their faces, so it can't live under `/vendor`. |
| `POST /vendor/invites/:token/signup` | `POST /invites/:token/signup` | Same reason — neutral, invitee-side. |
| onboarding "accept" (create org + link) | `POST /invites/:id/accept` | Folded into the neutral accept, which now also handles "pick an existing org". |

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

### 6.4 Removed code / logic — and why
- **`findVendorOrgsByEmail`** — resolution at add time is gone; the invitee resolves their own org.
- **addVendor service branches** — `linked / invited / ambiguous`, `vendorOrgId` disambiguation,
  self-link guard, reactivate-on-add → replaced by a simple "create invite".
- **Schemas** — `addVendorSchema`, `addVendorResultSchema`, `vendorCandidateSchema` (candidates).
- **Direct relationship writes at add time** — `insertPendingRelationship` /
  `reactivatePendingRelationship` as called by addVendor; the relationship is created only at
  **accept/finalize** now, so this moves there (and the add-time "23505 already-added" race handling
  goes away).
- **`inviteeRole` in the request body** — derived from the caller's portal instead (§1).
- **`relationship_status = 'pending'`** — likely unused (no relationship before accept); candidate
  for removal or reverting the column default (§9).

### 6.5 Concepts that survive but move
- Token + `hashToken` + preview + off-platform signup → **kept**, moved to neutral `/invites`.
- Sent-invites list + revoke → **kept**, same route name, now reading generalized `org_invites`.
- Services on the invite + carry-over to the relationship → **kept**.

---

## 7. What stays completely unchanged
- **Member-join invitations** (`invitations` table + `/…/invitations` routes) — a *different*
  system (join an org as a member). Untouched.
- **`org_relationships`** table, `services`, and `pending_approval → active` platform gate.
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

---

## 9. Decisions to lock before building
1. **Always invite** (even when the invitee already has a matching vendor org) — yes (consistency,
   invitee consents + picks). One extra step for the on-platform case.
2. **Keep the member→owner forward** (`org_selected` + `finalize`/`decline`) vs. restrict members to
   "create new org only". Plan assumes keep.
3. **`relationship_status = 'pending'`** — remove/repurpose since links now start at `pending_approval`,
   or keep for safety.
4. **`invitee_role` naming** — keep as-is (encodes B's side; maps customer/vendor cleanly).
5. **Inbox identity** — keyed by the logged-in user's **email**, independent of org/portal.
6. **Vendor-side accept/reject of relationships** — becomes redundant if the invite-accept *is* the
   vendor's acceptance; confirm the vendor doesn't need a second accept before platform approval.

---

## 10. Suggested build order
1. ~~Migrate `org_invites` (§8).~~ **Done** — applied as `0045`.
2. Create-invite + sent-list + revoke (inviter side).
3. Neutral inbox + public preview.
4. Accept — owner-direct + create-new-org paths (+ generalized off-platform signup).
5. Member-forward (`org_selected`) + owner finalize/decline.
6. Wire `org_relationships` creation at accept/finalize; keep platform approve/reject.
7. Delete redundant addVendor / vendor-invite routes & dead code (§6).
