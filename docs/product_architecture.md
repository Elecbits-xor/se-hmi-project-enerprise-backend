# XOR for Enterprise — Product Architecture

## What the product is

XOR for Enterprise is a multi-tenant B2B platform for the electronics manufacturing lifecycle. It connects organizations that buy and organizations that sell, while a central platform team oversees everything.

There are two distinct special entities, and keeping them separate is important:

- **XOR** is the platform owner. It runs the Admin Panel — the central authority that oversees every organization, sees all customers and vendors, and resolves issues. Think of it as the internal operations/support team (like an internal admin team at a large consumer platform). XOR is the referee, not a participant: it holds no customer or vendor relationships of its own.
- **Elecbits** is a regular vendor organization on the platform — *not* the platform owner. It registers through the Vendor Portal like any vendor and manages its own customers and vendors. The only thing special about Elecbits is that every customer organization is automatically connected to it as a vendor, because Elecbits is meant to provide services to all customers.

The product is accessed through three separate front doors:

- Customer Portal
- Vendor Portal
- XOR Admin Panel

All three run on one shared backend and one shared database. The portals are simply different views into the same system, scoped to who you are.

The core job of the platform is to let a customer create a manufacturing project, send it to chosen vendors, collect quotations back, pick one, and turn it into a purchase order — all while each company controls its own people's access and only sees the slice of the other side's data it has been explicitly given.

---

# The central idea: org, membership, portal

Everything rests on separating three concepts that are easy to conflate.

## Organization

An organization is a company — Bolt, Zomato, Elecbits. It's a single record.

Critically, an org is **not inherently "a customer" or "a vendor."** A company can buy and sell at the same time, so customer-ness and vendor-ness are not fixed labels on the org.

## User

A user is a single human, identified globally by email.

- One human.
- One login.
- Regardless of how many companies or portals they touch.

## Membership

A membership is the link that ties a user to an org on a specific portal with a specific role.

This is the heart of the model.

- Sign up through the Customer Portal → a membership whose portal is **customer**.
- Sign up through the Vendor Portal under that same company → a membership whose portal is **vendor**.
- A member of XOR's Admin Panel → a membership whose portal is **platform**.

So one org can have customer-side people and vendor-side people simultaneously. That's how a company that both buys and sells is represented:

- One org.
- Two faces.
- Expressed entirely through memberships.

Whether an org is "customer-capable" or "vendor-capable" is simply derived from which portals its memberships exist on; it's never a hardcoded role on the company.

---

# How signup and org creation work

When a person signs up on a portal, they give an org name. The system normalizes it and checks whether that org already exists.

## If it doesn't exist

- The org is created.
- This first person automatically becomes the Super Admin of that org on that portal.
- The Super Admin is the owner of that company's presence on the platform.

**Customer-org creation also auto-connects to Elecbits.** Whenever a new customer organization is created, the system automatically establishes an active relationship to Elecbits as a vendor. This is how every customer can immediately discover and work with Elecbits without needing an invite — the one system-driven exception to the invite-link-only rule below.

## If the org already exists

- The person joins it as an ordinary member.
- The existing Super Admins and Admins of that org on that same portal are notified, by in-app notification and email.

Portal scoping matters:

- When a new customer-side member joins, only customer-side Admins and Super Admins are notified.
- Vendor-side people of that same org are never notified, because they belong to a different portal face.

That's exactly the "only the customers who are admins get notified" rule — it falls out of the portal filter naturally.

A Super Admin can then invite teammates, assign them roles, and tune their permissions.

---

# How members are added

Two ways a person becomes part of an org:

1. **First signup** creates the org and makes that person Super Admin (above).
2. **A Super Admin directly creates a member.** The Super Admin registers the user — setting their email, an initial password, role, and portal — and the new person receives their login by email. They are forced to reset the password on first login. There is no separate invite-link step for adding teammates; the account is created directly.

---

# Roles and the permission system

> **Superseded.** The module × action matrix, role baselines, per-member overrides and `full_access` below describe a design that never shipped. Permissions are `resource:action` keys filed in a group hierarchy with dependencies, granted per membership through groups and inline grants; roles are free-text labels and only `owner` carries meaning. See `docs/permissions/permission-approach-architecture.md` (model) and `docs/permissions/route-permission-map.md` (which key gates which route). Kept for history.

There are three roles inside any org-portal:

- Member
- Admin
- Super Admin

However, roles alone aren't the whole permission story. The real power is a two-layer, fully dynamic permission system built around modules.

---

# Modules

The platform is organized into modules, including:

- Component Sourcing
- PCB Fabrication
- PCB Assembly
- Box Build
- RFQ
- Finance
- Purchase Order
- Inventory

New modules can be added later without touching code.

Each module has a set of actions, such as View, Create, Edit, Delete, Approve, and Full Access — plus module-specific actions like Import BOM or Send RFQ to Multiple Vendors.

Both modules and their actions live in the database as data, not code. This makes the permission scheme dynamic: adding a module, an action, or a permission is simply a database insert and never requires a schema or code change.

A permission is the pairing of a module and an action. For example:

```text
Component Sourcing : Delete
```

---

# Permission layers

Permissions are granted in two layers.

## 1. Role baseline

The role baseline defines what each role can do by default. For example, every Member can View and Create in Component Sourcing, while every Admin gets Full Access. New members inherit these automatically — no per-person assignment is required to get them started.

## 2. Per-member overrides

Per-member overrides are exceptions layered on top. A Super Admin can grant an individual an extra permission their role wouldn't normally have, or revoke a permission their role would normally include.

Examples:

- Give a plain Member Delete rights in one module.
- Prevent a specific person from accessing one module even though their role normally allows it.

A user can hold any number of permissions across any number of modules simultaneously. Each permission is simply another row, so there is effectively no limit.

---

# Permission resolution

When determining whether someone can perform an action, the system resolves access in this order:

1. **XOR platform members** (the Admin Panel) are allowed everything, on every organization.
2. **Super Admins** are allowed everything within their own org-portal.
3. **Explicit per-member overrides** — a grant or revoke on a specific module/action.
4. **Full Access on a module** acts as a wildcard for everything inside that module.
5. **Role baseline** permissions.
6. Otherwise, access is denied.

"Full Access" is deliberately a wildcard: it grants everything within that module and nothing in other modules.

Therefore:

> Permissions are given to roles by default and to individuals by exception.

Final access can be thought of as:

```text
Role baseline
+ Person-specific grants
- Person-specific revokes
```

---

# Multiple Super Admins, transfer, and protection

An org-portal is not limited to one Super Admin. The first signup becomes one automatically, but they may promote others — important for backups and co-founders.

To prevent orphaned organizations:

- The last remaining Super Admin cannot be removed.
- The last remaining Super Admin cannot be deactivated.
- They must first promote another Super Admin.

A Super Admin can hand ownership off by promoting another member and then stepping down. This keeps ownership resilient rather than fragile.

---

# Customer–vendor relationships

Customers and vendors are different companies. The connection between them is a first-class concept, separate from membership.

Membership answers "this user belongs to this org." It says nothing about which other companies that org does business with. That cross-company link is called a relationship.

Relationships are many-to-many:

- One customer can have many vendors.
- One vendor can have many customers.

---

# Creating relationships

Relationships are formed **only through invite links** — there is no public directory of organizations to browse and pick from. Customers onboard vendors via links, and vendors onboard customers via links.

A Super Admin (or anyone with relationship-management permission) generates an invite link. The link works for two cases:

- **The counterparty is new to the platform.** They open the link, sign up, and create their own new organization. The relationship between the two organizations is established in the same motion.
- **The counterparty is already on the platform.** They open the link while logged in and accept it, which establishes the relationship between the two existing organizations.

Either side may later remove an active relationship. An organization may never link to itself, even if it is both customer-capable and vendor-capable.

The single exception to "links only" is Elecbits: every customer organization is auto-connected to Elecbits as a vendor at creation, with no link required.

---

# Nested relationships

The platform supports nested business relationships, and this works naturally because a relationship is just a generic link between two organizations — there is no notion of a "top" organization or fixed levels.

An organization is a customer in some relationships and a vendor in others at the same time. Chaining these links is what creates nesting. For example:

- Bolt is a customer of Zomato, so Zomato is a vendor to Bolt.
- Bolt later takes on its own customers, so Bolt becomes a vendor to those organizations.
- Those organizations can in turn connect with their own customers and vendors.

This forms an arbitrarily deep, hierarchical structure with nothing capping its depth. Importantly, **nesting affects only the relationship graph — it never causes data access to flow down the chain** (see the next section).

---

# How work flows: projects, quotations, purchase orders

This workflow is what the entire access structure exists to support.

A project is created by, and owned by, a customer organization. The customer does **not** broadcast it to every linked vendor. Instead, they **explicitly share it with chosen vendors** — and sharing reaches exactly one hop, the direct partner, never further down any chain.

For example, if Bolt creates a project and shares it with Zomato, Zomato can access that project. That share gives access to Zomato only — not to Zomato's vendors, and not to Bolt's own customers. Access is never inherited transitively through the nested structure; it is always an explicit, one-hop grant from the project's owner.

Each vendor the project is shared with can submit a quotation. Many vendors may quote on the same project. The customer reviews all quotations and selects one — selection is a customer-only decision. The chosen quotation becomes a Purchase Order, which is then visible to both organizations.

The overall flow is:

```text
Customer-owned Project
        ↓
Shared with Selected Direct Vendors (one hop)
        ↓
Multiple Quotations
        ↓
Customer Selects Winner
        ↓
Purchase Order Shared Between Both Parties
```

---

# What each side can see across the boundary

This is where the permission system and the relationship system meet. The governing rule is simple:

> A viewer's permissions are always checked against their own organization — never against the other organization's permissions.

Nobody inherits another company's permissions.

For example, a customer Super Admin has access to all projects owned by their own organization and to the quotations vendors submit on them. That Super Admin then decides which members inside their own organization may see those modules.

A customer-side member only sees shared artifacts — quotations and purchase orders — and only if their own organization's permissions allow it. They never see the vendor's internal users, the vendor's other customers, the vendor's costs, or the vendor's unrelated projects. The same principle applies symmetrically for vendor users.

Therefore there are two independent gates, and both must permit access:

- The **relationship plus an explicit share** determines which data crosses organizational boundaries.
- Each organization's own **permission system** determines which of its users may see that crossed-over data.

---

# XOR as the platform owner

XOR is the platform owner and runs the Admin Panel. Its people sign up through the panel; the first to sign up becomes its Super Admin and can then add other members and assign them roles and permissions, exactly like any other organization.

XOR platform members sit above everyone else. They can see every organization, every customer, every vendor, and every relationship, and they can step in to resolve issues or fix data. Within the access resolver, platform members short-circuit directly to "Allowed" everywhere — effectively god mode — so XOR functions as the central support and operations team for the whole platform.

However, this power is fully audited rather than invisible. Every action a XOR member takes against another organization's data records the acting user, the affected organization, and the action performed. This transparency matters for enterprise customers.

XOR holds no customer or vendor relationships of its own — it is the referee, not a player.

---

# Elecbits as the universal vendor

Elecbits is a regular vendor organization, not the platform owner. It registers through the Vendor Portal and behaves like any other vendor: it has its own Super Admin, its own members, and it can add and manage its own customers and vendors through invite links.

The one special behavior is discovery: every customer organization is automatically connected to Elecbits as a vendor at the moment that customer org is created. This reflects that Elecbits is intended to provide services to all customers on the platform. Beyond that automatic connection, Elecbits participates in the platform exactly like any other organization.

---

# The audit trail

For a B2B enterprise platform, knowing **who did what** is essential. Every consequential action is logged, including permission changes, role changes, relationship creation and removal, project shares, quotation selections, purchase order creation, and every XOR act-as action.

Each audit record captures who performed the action, which organization it occurred in, what they did, which entity was affected, and what changed. This audit trail is what makes the platform defensible, transparent, and trustworthy for large enterprise clients.

---

# Summary of corrections from the earlier draft

- **XOR and Elecbits are separate organizations.** XOR is the platform owner / Admin Panel (the referee). Elecbits is an ordinary vendor org with one special trait — it is auto-connected to every customer. The earlier draft incorrectly described Elecbits as the platform owner.
- **Relationships form only through invite links**, not a directory. The directory browse-and-pick model is removed. Invite links handle both brand-new counterparties (sign up via link) and existing organizations (accept via link).
- **Elecbits auto-link** is the single sanctioned exception to the link-only rule.
- **Nested relationships** are explicitly supported, because relationships are generic many-to-many links with no fixed hierarchy.
- **Project visibility is an explicit, one-hop share**, decided by the project's owner — never inherited transitively through the nested chain. The earlier "invite specific vendors to quote" idea is refined to "explicitly share the project with direct vendors."
- **XOR seeding / signup:** XOR's first member signs up through the Admin Panel and becomes its Super Admin, then adds the rest of the platform team.