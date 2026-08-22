# Vendor Profile & Verification — Schema Design

Design of record for the vendor master (VM) data model. Source: `VM_field.xlsx` (12
service-category sheets). Goal: a **concrete, buildable** schema that holds a rich,
**per-service** vendor profile, supports **many documents**, exposes a **platform-verification
status** to the vendor and its customers, and — most importantly — **stays easy to extend as
fields keep growing** (adding a capability field must NOT need a migration).

---

## 1. The one fact that drives the whole design

Every one of the 12 sheets has the **same section skeleton** — a shared "core" plus a variable
capability block that differs per service:

- **Shared core (identical across all 12):** Basic Details, Industry/Service Fit,
  Communication Ownership, Contacts, Address & Geography, Commercial/Trade Terms,
  Compliance & Legal, Bank Details, Documents, Remarks.
- **Variable middle (per service):** PCB has *Plant Footprint / Construction & Materials /
  Trace-Via-Electrical / RF / Surface Finish*; Assembly has *Equipment / Technical Capability /
  Testing / Certifications*; Battery has *Voltage & Capacity range / Testing*; Packaging has
  *Lines / Machines / Lead times*; etc.

So: **a vendor has one core row + one detail set per service it offers.** That maps directly to
a supertype + a per-service child carrying a **JSONB `details`** bag.

---

## 2. Design principles (how it stays maintainable & scalable)

1. **Typed columns for what we query/gate on; JSONB for what varies or grows.**
   Status, verification, category, commercial terms → **columns** (indexable, type-safe).
   Per-service capability fields, tag lists → **JSONB validated by Zod**.
2. **A per-service details registry** (keyed by `service_category`) — one Zod schema per
   service, exactly like the existing `projects.source.ts` registry. Adding a capability field
   = editing that schema. **No migration.**
3. **Promote a JSONB field to a real column only when something starts filtering on it**
   (the rule already documented in `constants.ts`). Start in JSONB; graduate on demand.
4. **Reuse the base, don't duplicate it** (CLAUDE §3/§4). The vendor tables reference
   `organizations`, `billing_profiles`, `addresses`, and the `files` table — they don't copy
   those columns.
5. **Extend the org via a linked 1:1 table, never by widening `organizations`.** A vendor
   profile is the org's vendor-face detail; it hangs off `organizations` by `org_id`.

---

## 3. Tables at a glance

```
organizations (existing, reused)
  └─ vendor_profiles              1:1   the vendor "master" row (core + status + verification)
       ├─ vendor_service_offerings 1:N  one row per service offered  → details JSONB (per-category Zod)
       ├─ vendor_contacts          1:N  primary + secondary contacts
       ├─ vendor_bank_accounts     1:N  payout accounts (domestic + international)
       ├─ vendor_documents         1:N  file links, each with its own review status  → files
       └─ vendor_verification_reviews 1:N  platform review/decision audit trail

reused: organizations, billing_profiles, addresses, files (uploads)
```

**6 new tables — and it stays 6 no matter how many services or fields we add.** New service =
new enum value + one Zod schema (no table). New field = a Zod edit (no migration).

---

## 4. The tables and their fields

Convention: TS/Drizzle `camelCase` ↔ DB `snake_case`. `?` = nullable. FKs note their on-delete.

### 4.1 `vendor_profiles` — the master row (1:1 with an org's vendor face)

| Field | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `orgId` | uuid, **unique**, FK→organizations (cascade) | one vendor profile per org |
| `vendorStatus` | enum `vendor_status` | `active` \| `inactive` — platform CRM state |
| `qualificationStage` | enum `qualification_stage` | `prospect` \| `qualified` — platform CRM state |
| `ebPreferredSupplier` | smallint? | 1 highly / 2 moderate / 3 not preferred (platform-set) |
| `ebOwnerMembershipId` | uuid? FK→memberships (set null) | internal EB owner |
| `modeOfBusiness` | jsonb `string[]` | multi: manufacturer/distributor/trader/service_provider |
| `msme` | boolean? | |
| `yearOfEstablishment` | integer? | |
| `focusIndustries` | jsonb `string[]` | tag input |
| `focusProducts` | jsonb `string[]` | tag input |
| `catalogUrl` | text? | line-card / catalog link |
| `serviceSummary` | text? | "what service they offer" free text |
| `preferredCommModes` | jsonb `string[]` | call/mail/whatsapp/chatbot |
| `quotationTurnaround` | text? | kept free ("24h"/"3d") per the sheet |
| `domesticOrInternational` | enum `vendor_geography` | `domestic` \| `international` — gates conditional fields |
| `supplierBillingCurrency` | text? | INR/USD… |
| `incoTerms` | text? | EXW/FOB/DDP… (option list stays free) |
| `paymentAdvancePct` | numeric? | |
| `paymentAfterDeliveryPct` | numeric? | |
| `averageLeadTime` | text? | days/hours per product |
| `warrantyPolicy` | text? | + optional url in text |
| `ownershipType` | text? | Pvt Ltd/LLP/Proprietorship… |
| `tdsApplicable` | boolean? | domestic |
| `iecCode` | text? | import/export |
| `cinNumber` | text? | domestic |
| `verificationStatus` | enum `vendor_verification_status` | §6 |
| `submittedAt` | timestamptz? | |
| `verifiedAt` | timestamptz? | |
| `verifiedByMembershipId` | uuid? FK→memberships (set null) | platform reviewer |
| `rejectionReason` | text? | latest reason (full history in reviews) |
| `remarks` | text? | internal notes |
| `createdAt`/`updatedAt` | timestamptz | |

> PAN/GSTIN, legal name and the **registered** address are NOT here — they live on
> `billing_profiles` (`tax_id`, `tax_id_type`, `legal_name`, registered address), reused.

### 4.2 `vendor_service_offerings` — one per service, with the per-service `details`

| Field | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `vendorProfileId` | uuid FK→vendor_profiles (cascade) | |
| `serviceCategory` | enum `vendor_service_category` | one of the 12 (§5) |
| `offeringStatus` | enum `vendor_offering_status` | `active` \| `inactive` — pause a service |
| `details` | **jsonb** | ALL service-specific fields, validated by that category's Zod schema (§5) |
| `createdAt`/`updatedAt` | timestamptz | |
| — | unique `(vendorProfileId, serviceCategory)` | a vendor offers each category once |
| — | index on `serviceCategory` | "find vendors who do X" |

`details` examples (what lives in the JSONB, per category — the schema is Zod, not columns):
- **pcb_fabrication:** `{ vendorType[], layerCountMax, minTrace, minVia, surfaceFinishes[], hdi, flex, rigidFlex, rfCapable, ipcClass, testing[], … }`
- **assembly_ems:** `{ assemblyType, assemblySides[], perDayCapacity, monthlyCapacity, equipment{ aoi, xray, wave, … }, technical{ bga, finePitch, mixedTech, leadFree }, testing{ ict, fct, flyingProbe }, certifications[], … }`
- **battery:** `{ manufacturingLocations[], productionCapacityPerDay, capacityUnit, moq, voltageRange, capacityRange, testing[], certifications[] }`
- **enclosure:** `{ processTypes[], vendorType[], printing3d{ supported, materials[] }, injectionMolding{ supported, machines, materials[] }, vacuumCasting{ supported } }`
- **packaging:** `{ materials[], lineCount, machineCount, unitsPerDay, standardLeadTime, capabilities{ customDesign, dieline, labelPrinting } }`
- **other:** a permissive `{ notes, attributes? }` schema.

### 4.3 `vendor_contacts` — repeatable people

| Field | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `vendorProfileId` | uuid FK→vendor_profiles (cascade) | |
| `name` | text | |
| `designation` | text? | |
| `email` | text? | app rule: primary needs ≥1 of email/phone/whatsapp |
| `phone` | text? | |
| `whatsapp` | text? | |
| `preferredCommMode` | text? | |
| `isPrimary` | boolean, default false | ≥1 primary required (app-level) |
| `position` | integer, default 0 | ordering |
| `createdAt`/`updatedAt` | timestamptz | |

### 4.4 `vendor_bank_accounts` — payout accounts (domestic + international)

| Field | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `vendorProfileId` | uuid FK→vendor_profiles (cascade) | |
| `bankName` | text | |
| `branchName` | text? | |
| `accountNumber` | text | never logged (CLAUDE §6) |
| `beneficiaryName` | text | |
| `ifsc` | text? | domestic |
| `swiftBic` | text? | international |
| `iban` | text? | international |
| `routingCode` | text? | international |
| `bankCountry` | char(2)? | ISO country |
| `beneficiaryAddress` | text? | |
| `paymentCurrency` | text? | |
| `taxResidency` | text? | overseas supplier type |
| `bankContact` | text? | person/email/phone |
| `isDefault` | boolean, default false | unique default per profile (partial index) |
| `createdAt`/`updatedAt` | timestamptz | |

### 4.5 `vendor_documents` — many kinds, each independently reviewed (points at `files`)

| Field | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `vendorProfileId` | uuid FK→vendor_profiles (cascade) | |
| `serviceOfferingId` | uuid? FK→vendor_service_offerings (cascade) | set for service-specific certs; null = profile-level |
| `fileId` | uuid FK→files (restrict) | the actual bytes/metadata live in `files` |
| `docType` | text (constant-backed) | e.g. `pan_card`, `gst_certificate`, `cancelled_cheque`, `iso_9001`, `address_proof` — new kinds need no migration |
| `label` | text? | |
| `reviewStatus` | enum `document_review_status` | `pending` \| `approved` \| `rejected` |
| `reviewNote` | text? | |
| `reviewedByMembershipId` | uuid? FK→memberships (set null) | |
| `reviewedAt` | timestamptz? | |
| `expiresAt` | timestamptz? | certs that expire |
| `createdAt`/`updatedAt` | timestamptz | |
| — | index `(vendorProfileId, docType)` | |

### 4.6 `vendor_verification_reviews` — decision audit trail

| Field | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `vendorProfileId` | uuid FK→vendor_profiles (cascade) | |
| `fromStatus` | enum `vendor_verification_status` | |
| `toStatus` | enum `vendor_verification_status` | |
| `note` | text? | why (esp. rejection/changes) — vendor-visible |
| `reviewedByMembershipId` | uuid? FK→memberships (set null) | platform actor |
| `createdAt` | timestamptz | written in the SAME tx as the status change (CLAUDE §4) |

---

## 5. Reused existing tables (no duplication)

| Data | Lives in | Vendor tables just… |
|---|---|---|
| Name, website, industry, description, legal entity, annual turnover | `organizations` | reference `org_id` |
| Legal name, PAN/GSTIN/TIN (`tax_id` + `tax_id_type`), registered/billing address | `billing_profiles` | reference the org's billing profile |
| Shipping / warehouse / branch / HQ addresses, default flags | `addresses` (typed + `details` jsonb) | reuse; **extend** `address_type` (§7) |
| Uploaded file bytes + metadata (key, location, size, mime, uploader, project) | `files` | `vendor_documents.fileId` → `files.id` |

---

## 6. Enums (new + one extension)

Add to `shared/constants/constants.ts`, mirror as `pgEnum` — **only** what the platform
filters/gates on becomes a DB enum; free-growing option sets stay JSONB + Zod.

| Enum | Values (initial) |
|---|---|
| `vendor_service_category` | `component_sourcing, pcb_fabrication, assembly_ems, mechanical_electromech, enclosure, consumables, equipments, battery, logistics, packaging, testing_aero_defence, other` |
| `vendor_status` | `active, inactive` |
| `qualification_stage` | `prospect, qualified` |
| `vendor_verification_status` | `draft, submitted, under_review, verified, rejected, changes_requested` |
| `vendor_offering_status` | `active, inactive` |
| `document_review_status` | `pending, approved, rejected` |
| `vendor_geography` | `domestic, international` |
| `address_type` (**extend**) | add `warehouse, branch, hq` to existing `registered, shipping` |

**Stay JSONB + Zod (grow constantly, NOT enums):** `modeOfBusiness`, `focusIndustries`,
`focusProducts`, `preferredCommModes`, inco-terms list, certifications lists, `docType`, and
**all** per-service capability fields.

---

## 7. The scalability engine — the per-service details registry

Mirror `projects.source.ts`: a map from `vendor_service_category` → the Zod schema for that
offering's `details`.

```
VENDOR_DETAILS_SCHEMAS: Record<VendorServiceCategory, ZodSchema>
  pcb_fabrication -> pcbFabDetailsSchema
  assembly_ems    -> assemblyDetailsSchema
  …
  other           -> otherDetailsSchema   // permissive
```

- Writes go through `validateBody` with the schema picked from the registry by the request's
  `serviceCategory`. Reads map the row's `details` through the same schema (Swagger is
  generated from it — CLAUDE §14).
- The union of registered categories fails to compile until every category has a schema — same
  guardrail `projects.source.ts` uses — so a service can never be silently undocumented.

---

## 8. Verification model (vendor-facing vs customer-facing)

- **Vendor verification (global):** `vendor_profiles.verificationStatus`
  `draft → submitted → under_review → verified | rejected | changes_requested`.
  Platform-only transitions, each writing a `vendor_verification_reviews` row in the same
  transaction. The **vendor** sees the full status + per-document `reviewStatus` + latest note.
- **Relationship approval (already exists, unchanged):** `org_relationships.status`
  `pending_approval → active` is per customer↔vendor link.
- **Customer view is a narrow projection:** expose only `verification: verified | pending`
  (+ maybe `isActive`) on the customer's vendor read. Never expose `qualificationStage`,
  `ebPreferredSupplier`, rejection reasons, bank data, or raw documents.

---

## 9. How to extend later (the maintainability playbook)

| You want to… | You do | Migration? |
|---|---|---|
| Add a capability field to a service (e.g. PCB "max copper weight") | add it to that category's Zod schema in the registry | **No** |
| Add a whole new service (13th category) | add enum value + register one Zod schema | enum-only migration |
| Add a new document kind | add a value to the `docType` constant set | **No** |
| Add a new tag/list field (industries, comm modes) | add to the JSONB + Zod | **No** |
| Start filtering vendors by a JSONB field (e.g. "all HDI PCB vendors") | promote that one field to a column + backfill | one small migration |
| Add a core queryable field (e.g. a new status) | add a column/enum | one migration |

The default is **no migration**; migrations happen only when a field graduates to something we
query or gate on.

---

## 10. Access & tenancy

- **Vendor (owner/admin, vendor face):** edits profile classification, contacts, bank,
  addresses, service offerings + `details`, uploads documents, and **submits** for verification.
- **Platform:** sets `vendorStatus`, `qualificationStage`, `ebPreferredSupplier`, `ebOwner`,
  per-document `reviewStatus`, and drives `verificationStatus` (audited via reviews).
- **Customer:** reads only the derived verification/active projection for a vendor it is
  linked to.
- Every query is org-scoped; platform reads are the audited god-mode exception (CLAUDE §4/§12).

---

## 11. Build order

1. Enums + `vendor_profiles` (core + verification) — migration.
2. `vendor_contacts`, `vendor_bank_accounts`; extend `address_type`.
3. `vendor_service_offerings` + the **details registry** (`vendor.details.ts`), first two
   categories wired end-to-end (`pcb_fabrication`, `assembly_ems`); the rest follow the shape.
4. `vendor_documents` (+ `files` table) with per-doc `reviewStatus`.
5. Verification lifecycle + `vendor_verification_reviews` (platform, audited).
6. Vendor-facing endpoints (profile, offerings, contacts, bank, documents, submit).
7. Platform review endpoints (status/qualification/verify/reject, per-doc review).
8. Customer-facing derived verification projection.
9. Swagger throughout (generated from the same Zod schemas, incl. the registry).

---

## 12. Open decisions

1. **`docType`** enum vs constant-backed text → recommend **constant text** (like
   `tax_id_type`), promote to enum only if filtered on.
2. **Verification ↔ relationship coupling** → recommend independent states; platform *may*
   gate a link on `verified`.
3. **`modeOfBusiness`** jsonb vs `enum[]` → recommend **jsonb + Zod** for consistency.
4. **`vendor_bank_accounts` / `vendor_verification_reviews`** as tables vs (jsonb array /
   shared `audit_log`) → recommend keeping both as tables.
5. **Which capability fields (if any) to promote to columns** for cross-service search — start
   all in JSONB, promote on real demand.
