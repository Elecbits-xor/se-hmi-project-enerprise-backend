import {
  date,
  foreignKey,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { documents } from './documents.js';
import { poPiStatus } from './enums.js';
import { memberships, organizations } from './identity.js';
import { projects } from './projects.js';

/**
 * po_pi_agreements — the PO→PI commercial handshake between a customer and the vendor whose quote
 * it accepted (see docs/po-pi-approval-flow.md). It sits between "customer accepted an offer" and
 * "customer pays": the customer issues a PO, the vendor accepts it and issues a PI, the customer
 * accepts the PI, and only then (pi_accepted) is checkout allowed.
 *
 * KIND-AGNOSTIC on purpose. It does NOT reference the offer — the project already knows its
 * accepted offer (`<kind>_quotes.accepted_org_selection_id → selection → offer`), so the PO/PI is
 * rendered LIVE from that. This is safe because an accepted offer is accept-locked (frozen), and it
 * means a new project kind needs zero change here. The row is just `(project, vendor)` + the state
 * machine + who/when + optional rejection reasons and document keys.
 */
export const poPiAgreements = pgTable(
  'po_pi_agreements',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    projectId: uuid('project_id').notNull(), // the shared projects.id (the subject)
    customerOrgId: uuid('customer_org_id').notNull(), // the CUSTOMER org (buyer), denormalized

    // The accepted vendor (seller) this handshake is with.
    vendorOrgId: uuid('vendor_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),

    /**
     * The purchase order's own number — `PO/2026-27/0001` — allocated from the BUYER's counter
     * when the PO is issued, and never reallocated. A rejected PO that is raised again keeps it:
     * it is the same commitment revised, and a new number would strand the reference the
     * customer has already quoted to their vendor and their own finance team.
     *
     * Per customer org, not platform-wide, because the buyer issues this document — the same
     * rule `inwards` follows for receipts. A shared series would also tell every customer how
     * many POs the others have raised.
     *
     * Nullable only in principle: migration 0098 numbered the agreements raised before this
     * column existed, in the order they were actually issued, per buyer and financial year.
     *
     * Allocated from `org_code_sequences` (kind `po`) since the numbering was unified; the
     * dedicated `po_number_sequences` table it used to come from is gone, its counters carried
     * across. Numbers issued under the old table read `PO/2026-27/0023` and are reshaped by the
     * renumber planned in note 52 §2.
     */
    poNumber: text('po_number'),
    // The uniqueness key: `po_number` lowercased and trimmed, so two numbers that differ only in
    // case or padding cannot both exist. Stored rather than computed so the unique index is plain.
    poNumberKey: text('po_number_key'),

    /**
     * The proforma invoice's own number — `PI-2026-27-00007` — allocated from the SELLER's
     * counter at PI-issue, because the vendor issues the PI the way the customer issues the PO.
     * Each company's documents run in its own unbroken series.
     *
     * Not derived from the PO number, and that is the point: the two are documents of two
     * different companies. A vendor's PI series has to run unbroken across every customer they
     * sell to, so it cannot borrow a number that belongs to one buyer's series.
     *
     * Null on an agreement whose PI has not been issued yet, which is every row before
     * `po_accepted`.
     */
    piNumber: text('pi_number'),
    // The uniqueness key, exactly as `po_number_key` above: lowercased and trimmed, stored rather
    // than computed so the unique index is plain.
    piNumberKey: text('pi_number_key'),

    // Progression: po_issued → po_accepted → pi_issued → pi_accepted. Terminal: po_rejected /
    // pi_rejected (both release the accepted offer) and cancelled (deferred cancel-PO).
    status: poPiStatus('status').notNull().default('po_issued'),

    // Rejection reasons — REQUIRED when rejecting (enforced by the service/Zod), null otherwise.
    poRejectionNote: text('po_rejection_note'), // vendor's reason on reject PO
    piRejectionNote: text('pi_rejection_note'), // customer's reason on reject PI

    // Optional uploaded-document S3 KEYS (customer's PO pdf / vendor's PI pdf). We store the S3
    // object key directly, not a documents row. Null when no file was attached.
    //
    // NOT the generated PDF — see `poDocumentId` below. These two are reserved for the buyer
    // attaching its OWN purchase order in its own format instead of ours, which is a separate
    // feature; they are unused today (0 of 143 rows).
    poDocumentKey: text('po_document_key'),
    piDocumentKey: text('pi_document_key'),

    /**
     * The BACKEND-GENERATED PO and PI, as rows in `documents` — the file the two sides download.
     *
     * A documents row rather than a bare S3 key, unlike the two columns above, because a
     * generated PO has to be SHARED: the counterparty reads it through the ordinary
     * owner-or-shared download route, and it has to appear in the project's file room. A key
     * alone carries neither audience nor project.
     *
     * `set null` on delete: losing the row must not take the agreement with it. The next
     * download then regenerates, which is exactly the recovery we want.
     */
    poDocumentId: uuid('po_document_id'),
    piDocumentId: uuid('pi_document_id'),
    // The fingerprint of what each was rendered from lives on its `documents` row
    // (`content_hash`), as for every other generated PDF.

    // --- Party snapshots, frozen when the PO is raised (the buyer side) and the PI is issued
    //     (the seller side). A PO is a formal document, so the parties are captured at issue time
    //     rather than read live; checkout inherits these (each downstream stage re-freezes). ---
    // BUYER (customer) — snapshotted at PO-issue from the customer's chosen billing/shipping.
    billingSnapshot: jsonb('billing_snapshot'), // frozen BUYER billing profile
    shippingSnapshot: jsonb('shipping_snapshot'), // frozen SHIP-TO address, chosen by the buyer

    /**
     * The seller's half of the document, frozen at PI-issue exactly as the buyer's half is frozen
     * at PO-issue: the vendor's billing profile as it read that day, and the address the goods
     * are to leave from.
     *
     * Until these existed the PI had only the seller's TAX ID (`seller_tax_id` below) — the
     * vendor chose a billing profile and everything on it except the number was thrown away, so
     * a PI could not print who the seller was or where the goods were shipping from. A document
     * between two companies that names only one of them is not a document.
     *
     * Frozen rather than joined for the same reason the buyer's side is: the vendor may edit or
     * delete that profile tomorrow, and the PI has to keep saying what it said when it was
     * issued.
     */
    sellerBillingSnapshot: jsonb('seller_billing_snapshot'),
    sellerShipFromSnapshot: jsonb('seller_ship_from_snapshot'),

    /**
     * The terms & conditions each side printed on its half of the deal, frozen from the
     * `org_terms` set that side CHOSE — the buyer's at PO issue, the seller's at PI issue.
     *
     * Frozen rather than referenced by id, for the reason every other snapshot here is: an org
     * edits or retires a set, and the document it was already printed on has to keep saying what
     * it said. The frozen row carries its own `id`, so which set it came from is still answerable.
     *
     * Re-frozen on a re-issue, unlike `po_number`: a party that corrected its wording between a
     * rejected document and this one meant the correction to appear.
     *
     * Null is ordinary — terms are optional until the frontend can require them (note 59 §6), and
     * every agreement issued before this existed has none.
     */
    buyerTermsSnapshot: jsonb('buyer_terms_snapshot'),
    sellerTermsSnapshot: jsonb('seller_terms_snapshot'),
    placeOfSupply: text('place_of_supply'),
    buyerTaxId: text('buyer_tax_id'),
    buyerTaxIdType: text('buyer_tax_id_type'),
    // SELLER (vendor) — snapshotted at PI-issue from the vendor's billing profile. Null until then.
    sellerTaxId: text('seller_tax_id'),
    sellerTaxIdType: text('seller_tax_id_type'),

    /*
     * ── When the goods are wanted, and when they are promised ────────────────────────
     *
     * Two columns rather than one, because they are two different claims by two different
     * parties. The buyer states what they need before the PO is generated; the vendor states
     * what they commit to before the PI is. A single column would make the second overwrite
     * the first, and a PI that echoed the buyer's own date back would read as an acceptance
     * of it without being one.
     *
     * `date`, not `timestamp`: a delivery is agreed on a calendar day. A timestamp would carry
     * a time nobody stated and a zone that would move the day across a border.
     *
     * PER AGREEMENT, never per line. An order is delivered on a date; its lines do not each
     * arrive separately, and a PO carrying two hundred copies of one date is two hundred
     * chances for one of them to disagree. Staggered delivery, if it ever becomes real, is a
     * feature with its own shape rather than a column added speculatively.
     */

    /** What the BUYER asks for, stated before the PO is generated. */
    requiredDeliveryDate: date('required_delivery_date', { mode: 'string' }),

    /**
     * What the VENDOR commits to, typed before the PI is generated.
     *
     * Typed, never calculated. Deriving it from `bom_quote_offers.lead_time_days` would print
     * a commitment nobody looked at on a document they sign — and could not be done uniformly
     * anyway: lead time exists only for component sourcing, so fab, assembly and box build
     * would have nothing to compute from.
     */
    committedDeliveryDate: date('committed_delivery_date', { mode: 'string' }),

    // Actor + timestamp per transition — the audit trail of the handshake. Memberships set null on
    // delete so a departed member doesn't take the agreement's history with them.
    issuedByMembershipId: uuid('issued_by_membership_id').references(
      () => memberships.id,
      {
        onDelete: 'set null',
      },
    ),
    poRespondedByMembershipId: uuid('po_responded_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    piIssuedByMembershipId: uuid('pi_issued_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    piRespondedByMembershipId: uuid('pi_responded_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    poIssuedAt: timestamp('po_issued_at', { withTimezone: true }),
    poRespondedAt: timestamp('po_responded_at', { withTimezone: true }),
    piIssuedAt: timestamp('pi_issued_at', { withTimezone: true }),
    piRespondedAt: timestamp('pi_responded_at', { withTimezone: true }),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Tenant unfalsifiable + can only attach to a project the customer owns. The customer column
    // maps to projects.org_id (names differ across the FK — legal).
    foreignKey({
      columns: [t.projectId, t.customerOrgId],
      foreignColumns: [projects.id, projects.orgId],
      name: 'po_pi_agreements_project_fk',
    }).onDelete('cascade'),
    // One agreement per (project, vendor). A terminal row for the pair is reset + re-issued rather
    // than duplicated; the single-non-terminal-per-project rule is enforced in the service.
    unique('uq_po_pi_project_vendor').on(t.projectId, t.vendorOrgId),
    // Per buyer, not global: PO/2026-27/0001 is this customer's first PO of the year, and two
    // customers both holding that number is correct. NULLs are distinct, so the agreements
    // raised before numbering existed are unconstrained.
    unique('uq_po_pi_org_po_number').on(t.customerOrgId, t.poNumberKey),
    // The same rule on the seller's side, and keyed by the VENDOR: a PI number is unique within
    // the vendor issuing it, not within the customer receiving it, so two vendors both holding
    // PI-2026-27-00001 is correct and expected.
    unique('uq_po_pi_org_pi_number').on(t.vendorOrgId, t.piNumberKey),
    // The generated PO and PI. `set null` rather than `cascade`: a deleted document must not
    // take the agreement with it — the next download simply regenerates.
    foreignKey({
      columns: [t.poDocumentId],
      foreignColumns: [documents.id],
      name: 'po_pi_agreements_po_document_fk',
    }).onDelete('set null'),
    foreignKey({
      columns: [t.piDocumentId],
      foreignColumns: [documents.id],
      name: 'po_pi_agreements_pi_document_fk',
    }).onDelete('set null'),
    // The vendor's "POs sent to me" inbox.
    index('idx_po_pi_vendor').on(t.vendorOrgId),
    index('idx_po_pi_project').on(t.projectId),
  ],
);

export type PoPiAgreementRow = typeof poPiAgreements.$inferSelect;
