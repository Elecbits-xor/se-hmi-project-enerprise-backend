# 27 — Box Build: frontend flow after API integration

How the customer app should work once every Box Build endpoint is wired in: the screens, what
they look like, which call each interaction makes, and what the current frontend still has to
change to get there.

**Where things stand (2026-09-11)**

- **Backend** (`xor-enterprise-backend-demo`, `main`): 11 box build operations plus the shared
  upload mount, all in Swagger at `/docs`. The requirement gathering E2E in
  [26](26-e2e-test-plan-boxbuild-requirements.md) passed with 0 failures. It predates the BOM
  and firmware-picker endpoints and the switch from PUT to PATCH.
- **Frontend** (`xor-enterprise-frontend-demo`): the committed service still calls the legacy
  `/boxbuild/client` tree with an in-memory demo fallback, so nothing reaches this backend. A
  rewrite onto the org-scoped endpoints is **uncommitted** on branch `box-build` (34 modified,
  6 new files). This doc uses that branch's component and hook names, and
  [§8](#8-gaps-to-close-before-this-works) lists what still breaks.

Paths are relative to `/api/v1/customer/orgs/{orgId}`, and `{P}` stands for
`/boxbuild/projects/{projectId}`. **FE** file paths are relative to the frontend repo, **BE** to
the backend repo. Customer portal only: vendor and platform have no box build endpoints yet.

---

## 1. The journey

```mermaid
flowchart TD
  home["Home: Box Build hero tile"]
  list["Projects list: a Box Build row"]
  wizard["/boxbuild/new<br/>3-step create wizard"]
  req["/boxbuild/project/:id<br/>Requirement gathering"]
  sourcing["Component Sourcing, once<br/>PATCH {P}/sections/componentProcurement<br/>(BOM pairs live here)"]
  board["Board stages 1.3 to 1.4, x boardsCount<br/>PATCH {P}/boards/n/sections/:section"]
  pick["Pick firmware boards<br/>PUT {P}/firmware-boards"]
  fw["Firmware 1.5, per selected board"]
  product["Product stages 1.6 to 1.9<br/>PATCH {P}/sections/:section"]
  gate{"progress complete<br/>and agreement ticked?"}
  submit["POST {P}/submit-requirements"]
  done["Projects list<br/>project is now read-only"]
  future["Dashboard, quote, PO/PI<br/>no backend yet"]

  home --> wizard
  wizard -- "POST /boxbuild/projects 201" --> req
  list --> req
  req --> sourcing
  req --> board
  req --> pick
  pick --> fw
  req --> product
  sourcing --> gate
  board --> gate
  fw --> gate
  product --> gate
  gate -- no --> req
  gate -- yes --> submit
  submit -- "400 details.missing" --> req
  submit -- "200 REQUIREMENTS_SUBMITTED" --> done
  done -.-> future
```

## 2. Screens and routes

| Route | Screen (FE) | Reached from |
| --- | --- | --- |
| `/boxbuild/new` | `src/pages/Customer/Projects/BoxBuild/NewBoxBuild.page.tsx` | Home, Box Build hero tile |
| `/boxbuild/project/:id` | `src/pages/Customer/Projects/BoxBuild/BoxBuildRequirements.page.tsx` | wizard success, or a Box Build row on Projects |
| `/projects/boxbuild/:id` | Box Build dashboard | reserved, nothing to build it on yet ([§9](#9-not-backed-by-any-api-yet)) |

---

## 3. Screen 1 — create wizard (`/boxbuild/new`)

Three steps and one API call at the end. It only creates the project; every manufacturing
decision is made on the next screen.

```text
+- /boxbuild/new ----------------------------------------------------------+
| Complete Box Build                                                       |
| (1) Create Project > (2) Fill and Submit Requirements > (3) Dashboard    |
|                                                                          |
| +- Step 1 of 3: About the product -------------------------------------+ |
| | Project Name *        [Smart IoT Sensor Board V2               ]     | |
| | Industry *            [IOT                v]                         | |
| | Boards in product *   [2 v]  (1 to 4)        <- add this field       | |
| | Description           [What the product does ...               ]     | |
| | Payment terms *       [50% advance v]                                | |
| | Annual volume *       [5000      ]                                   | |
| | Target cost / unit *  [1200      ]  [INR v]                          | |
| | Expected timeline *   [6 months                                ]     | |
| |                                                                      | |
| |                                           [<- Cancel]  [Continue ->] | |
| +----------------------------------------------------------------------+ |
|                                                                          |
| Step 2 of 3: Who we should talk to (all optional)                        |
|   contact person, phone, email, reference link                           |
| Step 3 of 3: Check and create                                            |
|   read-only summary of both steps, then [Create Project ->]              |
+--------------------------------------------------------------------------+
```

| Form field | `POST /boxbuild/projects` body |
| --- | --- |
| Project name | `projectName` |
| Industry | `industry`, closed enum (see gap 2) |
| Boards in product | `boardsCount`, 1 to 4 |
| Description | `description`, omitted when blank |
| Payment terms | `preferredPaymentTerms`: 25, 50, 75 or 100 |
| Annual volume | `totalUnits` **and** `production.annualVolume` |
| Target cost per unit, currency | `production.targetCost: { amount, currency }`, currency INR or USD |
| (fixed) | `production.stage: "new_project"` |
| Expected timeline | `estimatedTimeline` |
| Contact person, phone, email, reference link | same names, all optional; phone sent without spaces, link must be http(s) |

- **201** returns the whole `BoxBuildProject`. Seed it into the project cache and navigate to
  `/boxbuild/project/:id` with history state `newlyCreated: true`. That shows a one-time
  "Project created" banner, which dismisses itself after 8 s and does not come back on refresh.
- **400** names the field. Keep the message in a callout on the wizard as well as in a toast.
- `boardsCount` matters most: it decides how many forms the next screen has, and no endpoint
  can change it later.

---

## 4. Screen 2 — requirement gathering (`/boxbuild/project/:id`)

### 4.1 Layout

Example: a 4-board product with firmware on boards 1 and 3.

```text
+- /boxbuild/project/:id --------------------------------------------------+
| +----------------------------------------------------------------------+ |
| | [<]  Requirement Gathering                 Completion  7/15 sections | |
| |      Tell us how each stage should be run.  [#######...............] | |
| +----------------------------------------------------------------------+ |
|      ^ sticky; the count is progress.completed / progress.required       |
|                                                                          |
| (v) Create Project > (2) Fill and Submit Requirements > (3) Dashboard    |
| (i) By Elecbits: full spec needed. By Customer: fields optional.         |
| (i) This product has 4 boards. Fabrication and assembly repeat per board. |
|                                                                          |
| [#] 1.2  All boards  By Elecbits  Component Sourcing / Procurement  [v]  |
|     [Electronic BOM] [Electro-mechanical BOM]  [+ Add another BOM]       |
| [#] 1.3  Boards 1 to 4         PCB Fabrication (4 cards)          [v]    |
| [ ] 1.4  Boards 1 to 4         PCB Assembly (4 cards)             [v]    |
| +- Before Stage 1.5: Which boards need firmware? ----------------------+ |
| | [x] Board 1   Gerber: main-mcu.zip                                   | |
| | [ ] Board 2   PCB Fabrication saved, no Gerber attached              | |
| | [x] Board 3   Gerber: radio-module.zip                               | |
| | [ ] Board 4   PCB Fabrication not filled in yet                      | |
| |                                                     [Save selection] | |
| +----------------------------------------------------------------------+ |
| [ ] 1.5  Board 1               Firmware Programming               [v]    |
| [ ] 1.5  Board 3               Firmware Programming               [v]    |
| [ ] 1.6                        Enclosure and Manufacturing        [v]    |
| [ ] 1.7                        Product Assembly (Box Build)       [v]    |
| [ ] 1.8                        Testing & Validation               [v]    |
| [ ] 1.9                        Packaging & Logistics              [v]    |
|                                                                          |
| +- Non-Exclusive Agreement (Required) ---------------------------------+ |
| | [ ] I confirm all the design files are our in-house proprietary ...  | |
| | (!) Signed NDA / Agreement will be shared after project review.      | |
| |                                   [Cancel]  [Submit Requirements ->] | |
| |                                 enabled at 15/15 with the box ticked | |
| +----------------------------------------------------------------------+ |
|                                                                          |
| [#] saved (green border)   [ ] not saved yet   [v] expand                |
+--------------------------------------------------------------------------+
```

On load, `GET {P}` and `GET {P}/sections` run in parallel behind a skeleton. The firmware picker
loads `GET {P}/firmware-boards` on its own.

**The card list comes from the project, not from a fixed list of eight:**

- the 2 board stages (1.3, 1.4), once per board
- firmware (1.5), once per board in `firmwareBoardIndexes`
- the 5 product stages (1.2 Component Sourcing, then 1.6 to 1.9), once each

So the required count is `2 × boardsCount + firmwareBoardIndexes.length + 5`, which is 15 in the
example. The header shows `progress.completed / progress.required` straight from the sections
response, and the client never counts. Cards are keyed by `(section, boardIndex)`, with
`boardIndex: null` for product stages. The firmware picker is not a section, so saving it
never moves the count.

### 4.2 The eight stages

| Stage | Section key | Filled | Handler options | Attachments |
| --- | --- | --- | --- | --- |
| 1.2 Component Sourcing | `componentProcurement` | once for all boards | Elecbits, Customer, **Hybrid** | `bomSets`: electronics + electro-mechanical pairs (plus Hybrid customer half); plus-button adds another pair. Alternate-part BOMs |
| 1.3 PCB Fabrication | `pcbFabrication` | per board | Elecbits, Customer | Gerber package (also labels the firmware picker), stack-up |
| 1.4 PCB Assembly | `pcbAssembly` | per board | Elecbits, Customer | pick-and-place, assembly drawing, STEP, stencil |
| 1.5 Firmware Programming | `firmware` | per **selected** board | Elecbits, Customer | firmware binary, programming SOP, test and boot scripts |
| 1.6 Enclosure | `enclosure` | once | Elecbits, Customer | CAD, manufacturing drawings, reference images, logo |
| 1.7 Product Assembly | `productAssembly` | once | Elecbits, Customer | assembly SOP, exploded view, wiring diagram |
| 1.8 Testing & Validation | `testingAndValidation` | once | Elecbits, Customer | test plan, fixture design, pass/fail criteria |
| 1.9 Packaging & Logistics | `packagingAndLogistics` | once | Elecbits, Customer | packaging artwork |

The payload fields for each stage are in BE `src/features/boxbuild/boxbuild-sections/*.schema.ts`.
Every schema is strict, so an unknown key is a 400 rather than silently dropped.

### 4.3 One stage card, expanded

```text
+- Stage 1.3 | Board 2 | By Elecbits --------------------------------------+
| PCB Fabrication                                                      [^] |
| Board specification, stack-up, surface finish and drill                  |
|--------------------------------------------------------------------------|
| Who handles this stage?                                                  |
| +- (o) By Elecbits -------------+  +- ( ) By Customer -------------+     |
| | We handle it end-to-end       |  | You provide materials / files |     |
| | All fields & files required   |  | All fields optional           |     |
| +-------------------------------+  +-------------------------------+     |
|                                                                          |
| Gerber Package *                                                         |
| +- Drop .zip or .gbr here, or browse ----------------------------------+ |
| | main-board-rev3.zip    2.4 MB    [##########......]  62%       [x]   | |
| +----------------------------------------------------------------------+ |
| Country       [India        v]                                           |
| Board spec    layers, size, material, surface finish ...                 |
| Remarks       [Anything the fabricator should know ...            ]      |
|                                                                          |
| (!) Wait for file uploads to finish or remove failed uploads             |
|                                                   [Mark as Complete (v)] |
+--------------------------------------------------------------------------+
```

- **Handler first.** *By Elecbits*: we run the stage, and every field and file is required.
  *By Customer*: the customer supplies it, and fields are optional. *Hybrid* (Component Sourcing
  only): the BOM is split, and each half gets its own alternates policy. Sent as
  `stageHandledBy`: `BY_ELECBITS`, `BY_CUSTOMER` or `HYBRID`.
- **Files upload as soon as they are dropped**, not on save, and come back as file refs.
- **Mark as Complete** validates, then PATCHes the **whole** section. The body replaces what was
  stored, so a field left out is erased. It is blocked while an upload is still running.
- A saved card gets a green border and can be re-saved until submission (`version` goes up each
  time). Collapsing hides a card without unmounting it, so half-filled fields and running
  uploads survive.

### 4.4 Save sequence

```mermaid
sequenceDiagram
  actor C as Customer
  participant Card as Stage card
  participant API as Backend
  C->>Card: Pick handler, fill fields
  C->>Card: Drop a file
  Card->>API: POST /uploads/boxbuild-attachment (multipart)
  API-->>Card: files[] with documentId, filename, key, location
  Note over Card: the file row shows progress, then holds the ref
  C->>Card: Mark as Complete
  Card->>Card: Validate. By Customer only checks no upload is running
  Card->>API: PATCH {P}/boards/2/sections/pcbFabrication (whole payload)
  API-->>Card: 200 BoxBuildSection, status draft, version n+1
  Card->>API: Refetch sections, project and firmware-boards
  API-->>Card: progress 8 of 15
  Card-->>C: Green border, header count goes up
```

### 4.5 Bills of Materials (inside Component Sourcing)

No separate card and no `PATCH {P}/boms`. The electronics and electro-mechanical dropzones sit
on the one Component Sourcing form, as `bomSets`. One pair covers every board; **Add another
BOM** appends a pair when a board has its own files (capped at `boardsCount` / 4). Hybrid adds
the customer-supplied half per pair. They save with **Mark as Complete** on that stage.

### 4.6 Firmware board picker

Sits above the firmware cards. One checkbox per board, labelled with the Gerber file from that
board's PCB Fabrication card so the customer can tell the boards apart. A board with no Gerber
yet still appears, with "PCB Fabrication not filled in yet". Ticks stay local until
**Save selection** sends `PUT {P}/firmware-boards` with `{ boardIndexes }`.

- Ticking a board adds its firmware card below and raises the required count.
- **Unticking a board that has a saved firmware form deletes that form** in the same request.
  Warn before saving, then show a warning toast naming the `deletedBoardIndexes` from the
  response.
- An empty selection is valid and means the product needs no firmware.

### 4.7 Submit

The last card on the page holds the *Non-Exclusive Agreement* checkbox and
**Submit Requirements**. The button is enabled only when
`progress.completed === progress.required` and the box is ticked.

`POST {P}/submit-requirements` with `{ ndaRequired: true }`:

- **200**: `phase` becomes `REQUIREMENTS_SUBMITTED` and every section moves from `draft` to
  `submitted`. Show a success toast, then go to Projects, since there is no dashboard yet.
- **400** with `error.details.missing: [{ section, boardIndex }]`: open and scroll to the first
  missing card. This is the same shape as `progress.missing`, so the page can also list what is
  left before the button is pressed.

---

## 5. States

**Project `phase`**

| `phase` | Header | Stage cards | Firmware picker | Bottom of page |
| --- | --- | --- | --- | --- |
| `PROJECT_CREATED` | live `x/N` | editable, green once saved | editable | agreement and Submit |
| `REQUIREMENTS_SUBMITTED` | `N/N` | read-only, every write is a 409 | read-only | "Requirements submitted" callout |

**Section `status`**, one per saved card

| `status` | Set by | Card |
| --- | --- | --- |
| (no row) | nobody yet | grey border, not counted |
| `draft` | customer save | green border |
| `submitted` | submission | green border, read-only |
| `under_review`, `approved`, `changes_requested` | a reviewer | status badge. **Reserved: no endpoint sets these yet** |

---

## 6. Every call, and when the UI makes it

Hooks are in FE `src/hooks/Customer/boxBuild/`, and all of them go through
`src/services/api/boxBuild.api.service.ts`.

| # | UI moment | Call | Hook | Afterwards |
| --- | --- | --- | --- | --- |
| 1 | Wizard, Create Project | `POST /boxbuild/projects`, 201 project | `useCreateBoxBuildProject` | seed project cache, open requirements |
| 2 | Requirements page load | `GET {P}` | `useBoxBuildProject` | drives the card list, firmware picker and lock state |
| 3 | Page load, and after every save | `GET {P}/sections`, returns `{ sections, progress }` | `useBoxBuildSections` | card data and the `x/N` count |
| 4 | Picker load, and after a fabrication save | `GET {P}/firmware-boards` | `useBoxBuildFirmwareBoards` | picker rows with Gerber names |
| 5 | File dropped in any zone | `POST /uploads/boxbuild-attachment`, multipart | `useUploadBoxBuildFiles` | `{ documentId, filename, key, location }` into the zone |
| 6 | File removed | `DELETE /uploads/boxbuild-attachment` with `{ keys }` | `useDeleteBoxBuildFiles` | fire and forget; the row is dropped at once |
| 7 | Mark as Complete, product stage (including Component Sourcing + BOM pairs) | `PATCH {P}/sections/{section}` | `useSaveBoxBuildSection` | refetch 2, 3, 4 |
| 8 | Mark as Complete, board stage | `PATCH {P}/boards/{n}/sections/{section}` | `useSaveBoxBuildSection` | refetch 2, 3, 4 |
| 9 | Save selection in the picker | `PUT {P}/firmware-boards` with `{ boardIndexes }` | `useReplaceFirmwareBoards` | refetch 2, 3, 4; warn on `deletedBoardIndexes` |
| 10 | Submit Requirements | `POST {P}/submit-requirements` with `{ ndaRequired }` | `useSubmitBoxBuildRequirements` | refetch 2, 3; go to Projects |
| 11 | Projects list, Box Build filter | `GET /projects?type=boxbuild` | existing projects hooks | a row opens `/boxbuild/project/:id` |

`GET {P}/sections/{section}` and `GET {P}/boards/{n}/sections/{section}` also exist. The page does
not need them, because call 3 already carries every payload.

## 7. Errors and what the customer sees

Error bodies are always `{ error: { message, code, details? }, requestId }`.

| Situation | Response | UI |
| --- | --- | --- |
| Wizard body rejected: enum, phone or URL | 400, the message names the field | callout kept on the wizard, plus a toast |
| Section payload fails its schema, including an unknown key | 400, `field.path: message; ...` | validation callout above Mark as Complete |
| Upload has the wrong extension or is over 100 MB | 400 | that file's row turns red, and saving stays blocked until it is removed |
| Firmware save for a board outside the selection | 409 | toast, then refetch the picker and project (another tab changed it) |
| Any write after submission | 409 | toast, then refetch the project so the page turns read-only |
| Submit with sections missing | 400 with `error.details.missing` | open and scroll to the first missing card, flag the rest |
| Project from another org, or a malformed id | 404 or 400 | Not Found screen |
| Section sent to the wrong scope, or `boardIndex` out of range | 400 naming the right path | should never happen, since cards come from the project; treat it as a bug |

---

## 8. Gaps to close before this works

Found by checking the `box-build` branch against the backend schemas. **Gaps 1 and 2 make every
project creation a 400**, and gap 3 makes multi-board projects unreachable, so nothing after
them can be exercised from the UI today.

1. **`production.stage` casing.** FE sends `'NEW_PROJECT'`
   (`src/pages/Customer/Projects/BoxBuild/boxBuild.data.ts:140`, typed at
   `src/types/services/api/boxBuild.api.type.ts:143`). BE only accepts `ongoing` or `new_project`
   (`src/shared/constants/constants.ts:171`). Send lower case.
2. **Industry values do not match.** FE offers `CONSUMER` to `OTHERS`, and for Other it replaces
   `industry` with whatever was typed (`src/constants/Customer/boxBuild/boxBuildOptions.constants.ts:26`,
   `boxBuild.data.ts:134`). BE is a closed enum: `AEROSPACE, AUTOMOTIVE, DEFENCE, ELECTRONICS,
   ENERGY, HEALTHCARE, INDUSTRIAL, IOT, MEDICAL, TELECOM, OTHER` (`constants.ts:179`), so
   `CONSUMER`, `OTHERS` and any free text are rejected. Use the BE list and send `OTHER`. The typed
   text has no field to go in: either drop that input or add an optional `industryOther` on BE.
3. **No boards field on the wizard.** Form state and validation already carry `boardsCount`
   (`boxBuild.data.ts:37`, `:84`), but the page renders no input for it and calls it "fixed at 1"
   (`NewBoxBuild.page.tsx:67`). Add a 1-to-4 select to step 1 and show it on the review step.
4. **Submitted projects still look editable.** The page leaves stage cards live after submission
   and tells the customer they can keep editing (`BoxBuildRequirements.page.tsx:197`, `:299`).
   BE rejects every write with a 409 once `phase` is `REQUIREMENTS_SUBMITTED`
   (`src/features/boxbuild/boxbuild.service.ts:93`). Lock every card from `phase` and change the
   callout copy.
5. **The button promises a quote.** "Submit & Generate Quote"
   (`src/components/Customer/BoxBuild/BoxBuildParts.shared.tsx:235`) and the "Project Dashboard"
   rail step have nothing behind them, and PO/PI explicitly excludes box build
   (BE `src/features/po-pi/po-pi.quote-source.ts:122`). Rename it to "Submit Requirements" until
   quoting exists.
6. **The submit error's missing-sections list is thrown away.** A 400 only becomes a toast
   (`BoxBuildRequirements.page.tsx:141`). Read `error.details.missing`, or `progress.missing`
   before the click, to open and scroll to those cards.
7. **FE's review vocabulary is wider than BE's.** FE locks a card on `approved` or `rejected` and
   expects a `history[]` (`src/utils/boxBuildSectionReview.ts:59`). BE has no `rejected`, no
   history, and nothing sets `under_review`, `approved` or `changes_requested` yet
   (`constants.ts:217`). Harmless for now, but do not design screens around it. The legacy
   section-name aliases (`src/constants/Customer/boxBuild/boxBuild.constants.ts:131`) can also go,
   since BE returns the camelCase keys.

## 9. Not backed by any API yet

- The Box Build dashboard (step 3 of the rail), quotes, PO/PI and payments
- The reviewer side: approving a section or requesting changes
- Vendor or platform views of a box build project
- Editing project basics (`boardsCount`, name, volume) after creation
- Showing the project phase on the Projects list: the list summary has only a name and a
  description (BE `src/features/projects/projects.dto.ts:64`)
