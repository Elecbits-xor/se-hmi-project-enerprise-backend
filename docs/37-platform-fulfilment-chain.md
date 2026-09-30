# Platform: Elecbits in the middle

**Status:** plan, not built yet. The decisions in section 10 were made on 29 Sep 2026.
**Who this is for:** anyone on the team, technical or not. Sections 1 to 9 use plain words.
Section 11 is for the developers who build it.

> The companies in the examples (Nova Drones, Kiran Components, Delta Parts, Sunrise EMS,
> Precision Plastics) are made up. Mouser, Digikey and JLCPCB are real suppliers the platform
> already talks to. The prices are round numbers chosen to make the maths easy.

---

## 1. The idea in one minute

Today a customer sends a project to vendors, and one of those vendors can be Elecbits. If
Elecbits wins, it has to **do the work itself**.

But Elecbits can't do everything itself yet. Often the smart move is:

1. Take the customer's job.
2. Hand parts of it to other vendors that Elecbits trusts.
3. Deliver the finished result to the customer under the Elecbits name.

That makes Elecbits a **middleman**. To the customer it is the **seller**. To its own vendors
it is the **buyer**. This doc explains how the platform will support that, and it covers the
**admin panel**, which is where Elecbits staff do all of it.

---

## 2. Elecbits wears three hats

![Elecbits has three hats: seller to customers, buyer from vendors, and the admin panel that controls both](./assets/37-platform-fulfilment-chain/01-three-hats.svg)

| Hat | What it means | Does it exist today? |
|---|---|---|
| **1. Seller** | Customers send projects to Elecbits, and Elecbits quotes and sells to them. | Yes (Elecbits' vendor face) |
| **2. Buyer** | Elecbits creates its own projects and buys from its vendors, like any customer. | No, we add it (Elecbits' customer face) |
| **3. Admin panel** | Elecbits staff log in here and use both hats from one place. | Partly (the `/platform` routes) |

The platform already lets one company be both a buyer and a seller. We call each role a
**face**. So we are not inventing a new idea, we are giving Elecbits the faces it is missing.

---

## 3. What changes

![Today the customer's project goes straight to each vendor. In the new model, Elecbits makes its own Project B and links it to the customer's Project A](./assets/37-platform-fulfilment-chain/02-today-vs-new.svg)

The key idea is this:

> **Elecbits never forwards the customer's project.** It creates **its own new project**
> (Project B) and links it to the customer's project (Project A).

Why a new project, and not just "share Project A with more vendors"?

- **Everything we already built works on Project B with no changes.** RFQ, quotes, PO, PI,
  orders, shipping and receiving all just work, because to the system Project B is a normal
  project with Elecbits as the customer.
- **The customer's data stays with the customer.** The vendor gets a copy of only what it
  needs, owned by Elecbits. It never touches Project A.
- **One job can become many Project Bs.** A box build can be split into steps, with one
  Project B per vendor (see section 7).

The **link** between A and B is a new, small record: "Project B does this part of Project A".
Only the admin panel can see it.

### Why a copy, and not "share with"

We looked at the other way: share Project A with the vendor and hide the parts it shouldn't
see. We chose the copy. This is the same choice Google Docs ("Make a copy") and Notion
("Duplicate") make when work is handed to someone on the other side of a wall.

**What gets copied, and what doesn't:**

| | What |
|---|---|
| **Copied** (small text) | Only the BOM lines Elecbits sends out, the quantity (Elecbits may raise it), and the specs the vendor needs for that step. |
| **Pointed to** (not uploaded again) | Files: gerbers, BOM files, drawings, PnP. The file is stored once; Project B points to it. |
| **Never copied** | Nova's name, contacts, addresses, notes, chat, its project number, Elecbits' price to Nova, Nova's PO/PI/orders, other vendors' quotes. |
| **Kept for Elecbits only** | Which Project A line each Project B line came from, and a version marker of Project A so the admin is warned when Nova changes something. |

**Why "share with" does not scale:**

- Every screen and API would need "who is looking, what do I hide" rules. Missing one leaks
  the customer's data, and every new feature adds more places to miss.
- Project A would hold two deals (Nova ↔ Elecbits and Elecbits ↔ Kiran). RFQ, quotes, PO/PI,
  orders, shipments, inward, GRN and IQC would all need a "which deal is this" marker.
- Nova's edits would reach Kiran live, changing a spec Kiran already priced.
- Elecbits could not change quantity or swap a part without an extra "override" layer, which
  is a copy under another name.

**The cost of the copy is small.** A few KB of text per project. 100,000 projects is a few
hundred MB. Files are not duplicated. In return, all the code we already have works on
Project B with no changes, and every new feature works for it automatically.

**It is a copy made once, not a live mirror.** If Nova changes Project A later, nothing on
Project B changes by itself. The link is marked **out of date** and the admin decides what to do.

---

## 4. The main rule: nobody sees past Elecbits

![Three columns with walls between them: what the customer sees, what the Elecbits admin sees, what the vendor sees](./assets/37-platform-fulfilment-chain/03-who-sees-what.svg)

We decided on **fully blind**:

- The **customer** sees only Elecbits: Elecbits' price, Elecbits' invoice, Elecbits' delivery.
  It never learns which vendor made its parts.
- The **vendor** sees only Elecbits: an Elecbits project, an Elecbits PO. It never learns who
  the end customer is.
- Only **Elecbits staff** see both sides, and only in the admin panel.

This protects Elecbits' margin, and it stops the customer and the vendor from making a deal
around Elecbits.

What this means in practice:

- Customer files (drawings, BOM files) are **copied** into Project B under Elecbits' name.
  They are never shared across.
- The customer's name, company and project number never appear on Project B.
- The link between A and B never appears in any customer or vendor screen or API response.

---

## 5. Example 1: Nova Drones buys parts through Elecbits

Nova Drones is building 500 flight controller boards. It needs 4 parts per board and sends a
**component sourcing** project to Elecbits.

| Part | How Elecbits gets it |
|---|---|
| Capacitors | Elecbits already has them in its own stock |
| MCU (the main chip) | Buys from **Mouser**, price comes straight from the Mouser API |
| IMU (motion sensor) | Buys from **Mouser**, same as above |
| Connectors | Asks two registered vendors, **Kiran Components** and **Delta Parts**, for a quote |

![Step by step flow between Nova Drones, Elecbits and the vendors, from sending the project to delivery](./assets/37-platform-fulfilment-chain/04-parts-example-flow.svg)

The same story in words:

1. **Nova sends Project A** to Elecbits. This already happens today.
2. **The admin looks at the parts list** and decides where each part comes from, as in the
   table above.
3. **Elecbits creates Project B**, holding just the connectors, and sends it to Kiran and Delta.
4. **The vendors quote.** Kiran quotes ₹18.00, Delta quotes ₹19.50.
5. **The compare screen** shows Nova's line next to both quotes. Kiran is cheaper. With a 15%
   margin, Elecbits' price is ₹20.70.
6. **Elecbits quotes Nova** for all 4 parts, using the normal quote screen.
7. **Nova accepts.** Nova sends a PO, Elecbits sends a PI, and Nova accepts the PI.
8. **The gate opens.** Nova is now committed, so Elecbits is allowed to buy (section 6).
9. **Elecbits accepts Kiran's quote** and sends Kiran a PO: "deliver to the Elecbits warehouse".
   It also places the Mouser order.
10. **Kiran ships.** Elecbits receives the connectors and checks them, the same way it checks
    any delivery today.
11. **Elecbits ships all 4 parts to Nova**, as one order with one invoice.

### Where the price comes from

![Price breakdown: the vendor's price, then shipping and duty for imports, then the Elecbits margin](./assets/37-platform-fulfilment-chain/05-where-the-price-comes-from.svg)

Elecbits' price to the customer uses **the same pricing the platform already has**:

> vendor's price + shipping + import duty = landed cost, then add the margin

The only new thing is that the "vendor's price" can now come from a Project B quote. Before,
it could only come from Mouser, Digikey or Elecbits typing it in. The system remembers which
vendor quote each customer price was built from, so the admin can always trace it back.

---

## 6. The buying gate: Elecbits buys only after the customer commits

![The customer deal must reach PI accepted before Elecbits can send a PO to its vendor](./assets/37-platform-fulfilment-chain/06-buying-gate.svg)

The risk of being a middleman is this: Elecbits buys from a vendor, then the customer backs
out, and Elecbits is left holding stock it can't use.

So there is a simple rule:

> Elecbits **cannot send a PO to a vendor** for a Project B until the customer has
> **accepted Elecbits' PI** on Project A.

Before that point, Elecbits can still do everything else on Project B: create it, send the
RFQ, collect quotes and compare them. Only the purchase itself is locked.

**Urgent jobs:** sometimes Elecbits needs to order early, for example when a part has a long
lead time. The admin can press **"commit at risk"**. It needs a written reason, and it is saved
in the audit log, so we always know who took the risk and why.

---

## 7. Example 2: a full box build, split across vendors

Nova Drones now wants **200 finished flight controllers**, each fully built and in a case. This
is a **box build** project. A box build has 8 steps:

| # | Step | In Example 2 |
|---|---|---|
| 1 | Getting the parts | Mouser (API) + Kiran (RFQ) |
| 2 | Making the bare PCBs | JLCPCB |
| 3 | Soldering parts on the PCBs | Sunrise EMS |
| 4 | Loading the firmware | Elecbits itself |
| 5 | Making the case | Precision Plastics |
| 6 | Putting the product together | Elecbits itself |
| 7 | Testing | Elecbits itself |
| 8 | Packing and shipping | Elecbits itself |

![The box build Project A is split by the admin into one Project B per vendor step; the steps Elecbits does itself get no Project B](./assets/37-platform-fulfilment-chain/07-box-build-split.svg)

How it works:

- **Nova sees one project and one price.** Nova accepts one box build quote from Elecbits,
  exactly as it does today.
- **Behind the scenes, the admin picks who does each step.** For each step a vendor does,
  Elecbits creates a Project B of the right type:
  - parts → a component sourcing project
  - bare PCBs → a PCB fabrication project
  - soldering → a PCB assembly project
- **Steps Elecbits does itself** get no Project B at all.
- **The case, firmware, testing and packing have no project type today.** We add a simple
  **service** project type for them: a description, files, quantity and a price. This is the
  only new project type the plan needs.

### How the goods move

![Parts and PCBs are drop-shipped to the assembler; assembled boards and cases go to the Elecbits warehouse; Elecbits finishes and ships to Nova](./assets/37-platform-fulfilment-chain/08-how-goods-move.svg)

Some steps need the output of other steps. Sunrise EMS can't solder anything until the parts
and the bare PCBs reach it. So:

- Mouser, Kiran and JLCPCB **drop-ship** straight to Sunrise EMS.
- Sunrise EMS and Precision Plastics ship to the **Elecbits warehouse**.
- Elecbits loads the firmware, tests, puts each board in its case, packs, and ships to Nova.

The admin panel shows the whole chain on one screen: every step, who is doing it, and where
it is (quoting, ordered, shipped, received).

---

## 8. Where the goods go

We decided: **the admin picks the delivery address on every PO to a vendor.**

| Option | When to use it | What the system does |
|---|---|---|
| **Elecbits warehouse** | Elecbits wants to check the goods, or combine them with other goods | The normal receiving flow: gate entry, GRN, quality check, stock |
| **Straight to the next vendor** | The goods are an input for another step (parts → assembler) | The vendor ships to that address, and Elecbits tracks it on the chain screen |
| **Straight to the customer** | Nothing more needs to happen to the goods | The vendor ships to the customer's address, recorded against Nova's order |

To keep things blind, a drop-ship PO shows **only an address**. It never shows who the
receiver is or who they work for.

---

## 9. When things go wrong

| What happens | What the system does |
|---|---|
| **Nova changes its requirements** after Project B was created | The link is marked **out of date**, and the admin sees what changed. The admin updates Project B, or cancels it and makes a new one. |
| **Nova rejects the PO or PI**, or cancels | Because of the buying gate, Elecbits normally hasn't bought anything yet. If it used "commit at risk", the audit log shows who and why. |
| **The vendor declines, or stops responding**, before any PO | The admin sends Project B's RFQ to other vendors. Nothing else changes. |
| **The vendor fails after the PO** (late, wrong, bad quality) | The admin cancels that link and creates a new Project B for another vendor. The old link is kept as history, marked **replaced**. Quality problems go through the normal NCR flow. |
| **A vendor's price goes up** after Elecbits already quoted Nova | The compare and chain screens show a **negative margin warning**. Elecbits decides whether to absorb it or talk to Nova. |
| **Elecbits has some of the parts** in stock | Those lines are left out of Project B. Elecbits supplies them itself. |
| **The vendor has a minimum order** larger than Nova needs | Elecbits can order more on Project B than Project A asks for. The extra goes into Elecbits' stock. |
| **A vendor tries to pass the job on** to another vendor | Not allowed. Only Elecbits can create links, and only one level deep. |
| **Elecbits just wants to buy something** for itself | It creates a normal project with its buyer hat, with no link. Nothing special happens. |
| **Elecbits wins a job and does it all itself** | Works exactly like today. No Project B is needed. |
| **Elecbits ends up as a vendor on its own project** | Must never happen. Today Elecbits is added to every new project automatically; we skip that for projects Elecbits owns. |

---

## 10. Decisions made (29 Sep 2026)

| Question | Decision |
|---|---|
| Who runs the admin panel? | **Elecbits.** Elecbits is the platform owner. This replaces the older idea in [`product_architecture.md`](./product_architecture.md) that XOR is a neutral referee and Elecbits is only a regular vendor. That doc needs updating to match. |
| Forward Project A, or create Project B? | **Create Project B** and link it to Project A. Copy only what the vendor needs, point to files instead of uploading them again, and copy once instead of keeping a live mirror (section 3). |
| Can the customer and the vendor see each other? | **No, fully blind** (section 4). |
| Where do the vendor's goods go? | **The admin picks on each PO** (section 8). |
| When can Elecbits buy from a vendor? | **After the customer accepts the PI**, with an audited "commit at risk" override (section 6). |
| Are Mouser / Digikey registered vendors? | **Both kinds are used.** Distributors stay API price sources, as today. Registered vendors get a Project B and an RFQ. One customer project can use both. |

---

## 11. For developers: what we build

### 11.1 What already exists and is reused

- The `/platform` route tree and the `loadPlatformMembership` gate (`src/routes/platform/index.ts`,
  `src/middleware/authorize.ts`).
- Faces: `enableFace` in `organizations.repository.ts` gives Elecbits a customer face.
- The full customer flow for Project B: RFQ, the quote tiers, PO/PI, orders, shipments, inward,
  GRN and IQC. **None of these change.**
- The landed cost and margin pricing in `component-sourcing.pricing.ts` and the other
  `*.pricing.ts` files.
- The `free_issue` inward kind, which already covers "the buyer sends material to the seller".
- The `platform_customer` and `platform_vendor` chat threads.

**Shortcut:** Elecbits staff get customer-face and vendor-face memberships in the Elecbits
org. The admin panel then calls the **existing** `/customer/orgs/:elecbitsOrgId/...` and
`/vendor/orgs/:elecbitsOrgId/...` routes for most steps. `/platform` only adds what is truly
new: the inbox, links, the compare view and the chain view.

### 11.2 New schema

| Table / column | Purpose |
|---|---|
| `organizations.is_platform_owner` | Marks the Elecbits org. `loadPlatformMembership` starts checking it, which closes the TODO in `authorize.ts`. |
| `audit_log` | Needed anyway, because CLAUDE.md requires it and it doesn't exist yet. Every link, cancel and "commit at risk" writes a row in the same transaction. |
| `project_links` | `upstream_project_id`, `upstream_org_id`, `downstream_project_id`, `downstream_org_id`, `scope` (`whole`, a box build line kind, or `bom_lines`), `status` (`active`, `stale`, `superseded`, `cancelled`), `created_by_membership_id`. There is a check that the downstream owner is the platform org. |
| `project_link_bom_lines` | Maps each Project A BOM line to its Project B BOM line. |
| Offer column `derived_from_selection_id` | On Elecbits' offer to the customer. It records which Project B quote the price was built from. |
| PO column `delivery_mode` | `elecbits_warehouse`, `drop_ship_vendor` or `drop_ship_customer`, plus the address snapshot. |
| `service` project type (phase 3) | For the case, firmware, testing and packing steps. |

All schema changes go through `npm run db:generate` as usual (CLAUDE.md §4).

### 11.3 New endpoints (all under `/platform`, all documented in Swagger)

| Method and path | What it does |
|---|---|
| `GET /platform/fulfilment/inbox` | Every project where Elecbits is a recipient: customer, type, status, deadline. |
| `POST /platform/fulfilment/projects/:projectId/links` | Creates Project B from Project A, either the whole project, a box build step, or chosen BOM lines. The copy, the link and the audit row are written in one transaction. |
| `GET /platform/fulfilment/projects/:projectId/chain` | The full chain view: Project A, every Project B, their status, buy price, sell price and margin. |
| `GET /platform/fulfilment/links/:linkId/comparison` | Customer lines next to the vendor quotes, with the margin for each. |
| `POST /platform/fulfilment/links/:linkId/cancel` | Cancels or replaces a link. Needs a reason. Audited. |

### 11.4 Changes to existing code

- `addElecbitsRecipient` (`rfq.repository.ts`) skips projects owned by the platform org.
- The downstream PO issue (`po-pi` service) checks the gate. On a linked Project B it refuses
  with `UPSTREAM_NOT_COMMITTED` until Project A's agreement is `pi_accepted`, unless
  `commitAtRisk: true` and a reason are sent.
- Customer and vendor reads never expose `project_links`. Add a test for this.

### 11.5 Phases

| Phase | Scope |
|---|---|
| **1. Foundation** | `is_platform_owner`, `audit_log`, Elecbits customer face and staff memberships, the self-recipient fix. |
| **2. Parts chain** | Links, the inbox, the compare view, derived offers, the buying gate, `delivery_mode`. This is Example 1. |
| **3. Box build split** | Per-step links, the chain view, the `service` project type. This is Example 2. |
| **4. Fab and assembly** | Whole-project links for PCB fabrication and assembly jobs, reusing phase 2. |

### 11.6 Still open

- **Roles inside the admin panel.** Today every platform member can do everything. Do we need
  separate roles, for example sales (quotes to customers) and purchase (POs to vendors)?
- **Order of steps in a box build.** Should the system block the assembly PO until the parts
  and PCB orders are placed, or only show a warning?
- **Update [`product_architecture.md`](./product_architecture.md)** so that it describes
  Elecbits as the platform owner, as decided above.
