# 47 — Project Schedule

The vendor's plan for delivering a project: a list of named stages, each with a start date and an
end date, drawn as a Gantt chart. Set by hand by the vendor.

---

## 1. Principles

- **Generic.** The same feature serves every project type: component sourcing, PCB fabrication,
  PCB assembly, box build and any type added later. Nothing in it depends on the project type.
- **No constants, no enums.** Stage names are free text the vendor writes. There is no stage list
  in code and no pg enum. A box build vendor might write "Mould tooling, PCB assembly, Final
  assembly, Testing"; a fabrication vendor might write "CAM review, Fabrication, E-test".
- **Only dates.** A stage is a name, a start date and an end date. Nothing else is stored about its
  progress.
- **Status is derived, never stored.** It is read from the dates against today (§3).

---

## 2. Schema

The feature adds **three new tables**:

- `project_schedules`: one row per (project, vendor), holding the schedule's version history.
- `project_schedule_items`: one row per stage on a schedule.
- `project_schedule_item_assignees`: the vendor's team members on each stage, any number per stage.

They reference four tables that already exist and are not changed: `projects`, `organizations`,
`memberships` and, for the "is this org a vendor on the project" check, `rfq_recipients`.

### 2.1 Tables at a glance

| Table | New or existing | Role in the schedule |
|---|---|---|
| `project_schedules` | **New** | One vendor's schedule on one project, with its `versions` history |
| `project_schedule_items` | **New** | One row per stage: name, start date, end date |
| `project_schedule_item_assignees` | **New** | One row per person per stage |
| `projects` | Existing, unchanged | The project the schedule belongs to (all project types) |
| `organizations` | Existing, unchanged | The vendor org that owns the schedule; the customer org that owns the project |
| `memberships` | Existing, unchanged | The assignees, and who created a stage or version |
| `rfq_recipients` | Existing, unchanged | Proves a vendor is on the project (read only) |

### 2.2 Relationships

```
organizations (customer) ──< projects ──< project_schedules >── organizations (vendor)
                                │                │
                                │                └──< project_schedule_items
                                │                          ├──< project_schedule_item_assignees >── memberships
                                │                          └──> memberships (created by)
                                │
                                └──< rfq_recipients ──> organizations (vendor)
```

- One project has at most one schedule per vendor.
- One schedule has many stages.
- Each stage has any number of assignees (none, one or several) and at most one creator.

---

### 2.3 New table: `project_schedules`

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `project_id` | uuid | no | | The project. Composite FK with `org_id` |
| `org_id` | uuid | no | | The org that owns the project (the customer) |
| `vendor_org_id` | uuid | no | | The vendor whose schedule this is. FK `organizations.id` |
| `versions` | jsonb | no | `'[]'` | The latest 5 saved states of the schedule, oldest first (see below) |
| `created_at` | timestamptz | no | `now()` | |
| `updated_at` | timestamptz | no | `now()` | Moves with every saved version |

Created the first time the vendor adds a stage.

#### `versions`: an array of objects

Every add, edit and delete appends one object: the schedule's full list of stages **after** that
change. `version` counts from 1.

**At most 5 versions are kept, the latest ones.** When there are already 5 and the vendor makes
another change, the oldest is dropped and the new one goes on the end. Numbers keep counting:
after 9 changes the array holds versions 5 to 9, so a number always means the same state. The
limit is `PROJECT_SCHEDULE_MAX_VERSIONS` in `src/shared/constants/constants.ts`.

```json
[
  {
    "version": 1,
    "createdAt": "2026-11-11T05:29:13.568+00:00",
    "createdByMembershipId": "…",
    "items": [
      { "id": "…", "name": "PCB assembly", "assigneeMembershipIds": ["…", "…"], "startDate": "2026-11-10", "endDate": "2026-11-18" }
    ]
  },
  {
    "version": 2,
    "createdAt": "2026-11-12T09:02:41.112+00:00",
    "createdByMembershipId": "…",
    "items": [
      { "id": "…", "name": "PCB assembly", "assigneeMembershipIds": ["…", "…"], "startDate": "2026-11-10", "endDate": "2026-11-20" }
    ]
  }
]
```

- The snapshot's items are in display order (start date, end date, name).
- Item `id`s stay the same across versions, so comparing two versions shows exactly which stage
  moved.
- The version is written in the same transaction as the change, under a row lock on the schedule.
  So the history has no gaps, and two concurrent edits cannot take the same number.
- A change that is refused (bad dates, wrong assignee) saves no version.
- Each item's `assigneeMembershipIds` is the stage's assignees at that version, sorted by id.

#### Constraints and indexes

| Name | Definition | Why |
|---|---|---|
| `project_schedules_pkey` | `PRIMARY KEY (id)` | |
| `project_schedules_project_fk` | `(project_id, org_id)` → `projects (id, org_id)`, on delete cascade | The row cannot name a project under the wrong owner; removing the project removes its schedules |
| `project_schedules_vendor_org_id_organizations_id_fk` | `vendor_org_id` → `organizations (id)`, on delete cascade | Removing the vendor org removes its schedules |
| `uq_project_schedules_project_vendor` | `UNIQUE (project_id, vendor_org_id)` | One schedule per vendor per project; also the index for every read |
| `project_schedules_versions_is_array` | `CHECK (jsonb_typeof(versions) = 'array')` | `versions` is always an array |
| `project_schedules_versions_max` | `CHECK (jsonb_array_length(versions) <= 5)` | Never more than 5 versions stored |

---

### 2.4 New table: `project_schedule_items`

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `schedule_id` | uuid | no | | The schedule. FK `project_schedules.id` |
| `name` | text | no | | The stage name, free text. Must not be blank |
| `start_date` | date | no | | |
| `end_date` | date | no | | Must be on or after `start_date` |
| `created_by_membership_id` | uuid | yes | | FK `memberships.id` |
| `created_at` | timestamptz | no | `now()` | |
| `updated_at` | timestamptz | no | `now()` | |

The project, customer and vendor are read through `schedule_id`, so they are not repeated here.

#### Constraints and indexes

| Name | Definition | Why |
|---|---|---|
| `project_schedule_items_pkey` | `PRIMARY KEY (id)` | |
| `project_schedule_items_schedule_id_project_schedules_id_fk` | `schedule_id` → `project_schedules (id)`, on delete cascade | Removing the schedule removes its stages |
| `project_schedule_items_created_by_membership_id_memberships_id_fk` | `created_by_membership_id` → `memberships (id)`, on delete set null | Same, for the creator |
| `project_schedule_items_dates` | `CHECK (end_date >= start_date)` | A stage cannot end before it starts |
| `project_schedule_items_name_not_blank` | `CHECK (btrim(name) <> '')` | No empty stage names |
| `idx_project_schedule_items_schedule` | `(schedule_id, start_date)` | A schedule's stages, in display order |

---

### 2.5 New table: `project_schedule_item_assignees`

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `item_id` | uuid | no | | The stage. FK `project_schedule_items.id` |
| `membership_id` | uuid | no | | One of the vendor's members. FK `memberships.id` |
| `created_at` | timestamptz | no | `now()` | |

A join table rather than a uuid array on the stage, so every assignee is a real foreign key.

#### Constraints and indexes

| Name | Definition | Why |
|---|---|---|
| `project_schedule_item_assignees_pk` | `PRIMARY KEY (item_id, membership_id)` | One row per person per stage; also the index for "who is on this stage" |
| `project_schedule_item_assignees_item_id_project_schedule_items_id_fk` | `item_id` → `project_schedule_items (id)`, on delete cascade | Removing a stage removes its assignees |
| `project_schedule_item_assignees_membership_id_memberships_id_fk` | `membership_id` → `memberships (id)`, on delete cascade | A member leaving drops off every stage; the stage stays |
| `idx_project_schedule_item_assignees_membership` | `(membership_id)` | "Which stages is this person on", and the cascade on member removal |

---

### 2.6 SQL

Migration `migrations/0207_add-project-schedules.sql`, generated from
`src/db/schema/project-schedules.ts`:

```sql
CREATE TABLE project_schedules (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id     uuid        NOT NULL,
  org_id         uuid        NOT NULL,
  vendor_org_id  uuid        NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  versions       jsonb       NOT NULL DEFAULT '[]'::jsonb,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT project_schedules_project_fk
    FOREIGN KEY (project_id, org_id) REFERENCES projects (id, org_id) ON DELETE CASCADE,
  CONSTRAINT uq_project_schedules_project_vendor UNIQUE (project_id, vendor_org_id),
  CONSTRAINT project_schedules_versions_is_array CHECK (jsonb_typeof(versions) = 'array'),
  CONSTRAINT project_schedules_versions_max CHECK (jsonb_array_length(versions) <= 5)
);

CREATE TABLE project_schedule_items (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  schedule_id               uuid        NOT NULL REFERENCES project_schedules (id) ON DELETE CASCADE,
  name                      text        NOT NULL,
  start_date                date        NOT NULL,
  end_date                  date        NOT NULL,
  created_by_membership_id  uuid        REFERENCES memberships (id) ON DELETE SET NULL,
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT project_schedule_items_dates CHECK (end_date >= start_date),
  CONSTRAINT project_schedule_items_name_not_blank CHECK (btrim(name) <> '')
);

CREATE INDEX idx_project_schedule_items_schedule
  ON project_schedule_items (schedule_id, start_date);

CREATE TABLE project_schedule_item_assignees (
  item_id        uuid        NOT NULL REFERENCES project_schedule_items (id) ON DELETE CASCADE,
  membership_id  uuid        NOT NULL REFERENCES memberships (id) ON DELETE CASCADE,
  created_at     timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT project_schedule_item_assignees_pk PRIMARY KEY (item_id, membership_id)
);

CREATE INDEX idx_project_schedule_item_assignees_membership
  ON project_schedule_item_assignees (membership_id);
```

#### Not stored, on purpose

| Left out | Why |
|---|---|
| `status` | Derived from the dates (§3) |
| `position` | Order comes from `start_date` |
| `started_at` / `completed_at` | A schedule is a plan of dates, not a progress tracker |
| Stage type or category | Would need a constant list; names are free text |
| A separate versions table | A version is only ever read whole, never queried into |

---

### 2.7 Existing tables it uses (unchanged)

Only the columns the schedule reads or references are listed.

#### `projects`

| Column | Type | Null | Used for |
|---|---|---|---|
| `id` | uuid | no | PK; target of the composite FK |
| `org_id` | uuid | no | The customer org; second half of the composite FK |
| `type` | `project_type` enum | no | Not used: the schedule works the same for every type |

Unique `uq_projects_id_org (id, org_id)` is what the composite FK points at.

#### `organizations`

| Column | Type | Null | Used for |
|---|---|---|---|
| `id` | uuid | no | PK; `project_schedules.vendor_org_id` points here |
| `name` | text | no | The vendor name in the response |

#### `memberships`

| Column | Type | Null | Used for |
|---|---|---|---|
| `id` | uuid | no | PK; `project_schedule_item_assignees.membership_id` and `created_by_membership_id` point here |
| `user_id` | uuid | no | Joined to `users.full_name` for each assignee's name |
| `org_id` | uuid | no | Must equal the schedule's `vendor_org_id` for every assignee (either face) |

#### `rfq_recipients` (read only)

| Column | Type | Null | Used for |
|---|---|---|---|
| `project_id` | uuid | no | The project sent out |
| `org_id` | uuid | no | The customer org |
| `vendor_org_id` | uuid | no | A row here means this vendor is on the project and may keep a schedule |

Unique `uq_rfq_recipients_project_vendor (project_id, vendor_org_id)`.

---

### 2.8 Rules enforced in the service

- The vendor must be on the project: an `rfq_recipients` row for (`project_id`, `vendor_org_id`).
  Elecbits is covered by the same row, since it is added as a recipient on every customer project.
  Reading needs the row alone; adding, editing and deleting also need the customer relationship
  to still be active (`403 RFQ_ACCESS_REVOKED` otherwise), the same split chat uses.
- Every assignee must be a membership of `vendor_org_id`, on either face (the same rule as a
  location's manager); repeats in a request are ignored. The UI picks them from the org's Team
  roster (`GET .../members`), which is owner-only, so only owners can change assignees.
- A vendor can read and write only the schedule with its own `vendor_org_id`.
- Every add, edit and delete runs in one transaction: lock the schedule row, make the change,
  append the version.
- `org_id` is always taken from the RFQ share (the customer), never from the request.

---

## 3. Derived status

Computed when reading, from today's date in India time (`Asia/Kolkata`):

| Status | Condition |
|---|---|
| **Upcoming** | `today < start_date` |
| **In progress** | `start_date <= today <= end_date` |
| **Ended** | `today > end_date` |

The API returns it as a computed field, so the frontend never works it out on its own.

---

## 4. API

The same routes for every project type, because the schedule hangs off the `projects` supertype.

### Vendor portal

| Method | Path | Purpose |
|---|---|---|
| GET | `/vendor/orgs/:orgId/projects/:projectId/schedule` | Own schedule on the project |
| POST | `/vendor/orgs/:orgId/projects/:projectId/schedule/items` | Add a stage |
| PATCH | `/vendor/orgs/:orgId/projects/:projectId/schedule/items/:itemId` | Edit a stage |
| DELETE | `/vendor/orgs/:orgId/projects/:projectId/schedule/items/:itemId` | Delete a stage |

### Customer portal

| Method | Path | Purpose |
|---|---|---|
| GET | `/customer/orgs/:orgId/projects/:projectId/schedule` | Every vendor's schedule on the project |

### Response shape

```json
{
  "schedules": [
    {
      "vendor": { "orgId": "…", "name": "Elecbits" },
      "version": 3,
      "startDate": "2026-11-10",
      "endDate": "2026-12-05",
      "items": [
        {
          "id": "…",
          "name": "PCB assembly",
          "assignees": [
            { "membershipId": "…", "name": "Neha" },
            { "membershipId": "…", "name": "Meera" }
          ],
          "startDate": "2026-11-10",
          "endDate": "2026-11-18",
          "status": "in_progress"
        }
      ]
    }
  ]
}
```

On the vendor route `schedules` holds one entry (its own). The schedule-level `startDate` and
`endDate` are the earliest start and latest end across its items, computed, not stored.

### Request bodies

- **POST:** `{ name, startDate, endDate, assigneeMembershipIds? }`
- **PATCH:** any of the same fields. `assigneeMembershipIds` replaces the stage's assignees with
  exactly that list; `[]` clears them; leaving it out keeps them.

### Write responses

Each write answers with the version it saved: POST `201 { id, version }`, PATCH and DELETE
`200 { version }`.

### Permissions

| Key | Face | Route | Standard Access |
|---|---|---|---|
| `project-schedule:view` | customer, vendor | the GETs | yes |
| `project-schedule:create` | vendor | POST | yes |
| `project-schedule:update` | vendor | PATCH | yes |
| `project-schedule:delete` | vendor | DELETE | yes |

Groups: `grp_customer_project_schedule` (under Projects) and `grp_vendor_project_schedule`.
Create, update and delete each depend on `project-schedule:view`.

### Error codes

| Status | Code | When |
|---|---|---|
| 400 | `SCHEDULE_DATES_INVALID` | A PATCH would leave the end date before the start date |
| 400 | `SCHEDULE_ASSIGNEE_INVALID` | An assignee is not a member of the vendor org |
| 403 | `RFQ_ACCESS_REVOKED` | The customer relationship has ended (writes only) |
| 404 | `PROJECT_NOT_FOUND` | Customer: not this org's project. Vendor: not shared with it |
| 404 | `SCHEDULE_ITEM_NOT_FOUND` | The stage is not on this vendor's schedule |

---

## 5. Decisions taken for the first version

1. **When the vendor can set it:** any time once the project is shared with it. A later gate (quote
   accepted, PO raised, advance verified) would be one extra check in the service.
2. **Notifications:** none yet. The customer sees changes the next time it opens the schedule.

---

## 6. Out of scope

- **Milestones** (automatic key dates): a separate feature and doc.
- Dependencies between stages and progress percentages.
- An endpoint to read past versions: they are stored now, and can be exposed when the UI needs
  them.
