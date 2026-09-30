import {
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { vendorReturnNoteType } from './enums.js';
import { memberships, organizations } from './identity.js';
import { projects } from './projects.js';

/**
 * The paper that travels with rejected goods going back to their vendor.
 *
 * A DOCUMENT, not a workflow: it is created once, printed, and put in the box. It carries no
 * status and moves no stock — the material already left `rejected` when the NCR's
 * return-to-vendor disposition was posted, and the note only says in writing what is in the
 * carton and why.
 *
 * It has no lines table. Its lines are the NCRs that point at it (`ncrs.vendor_return_note_id`),
 * and everything a line prints — part, lot, GRN, quantity, defect — is read through the NCR's
 * inspection. Copying those onto the note would give it a second version of the facts that could
 * disagree with the NCRs it came from, and the single column on the NCR is also what stops one
 * report from going out on two notes.
 */
export const vendorReturnNotes = pgTable(
  'vendor_return_notes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    // `RTN-EL-000001`, from the org's own counter, allocated in the transaction that inserts.
    noteNumber: text('note_number').notNull(),
    noteType: vendorReturnNoteType('note_type').notNull(),

    /**
     * Who the carton goes to. Every NCR on the note shares this vendor — two vendors are two
     * addresses and so two boxes. The id is null for a supplier who is not on the platform; the
     * name is a SNAPSHOT of what the receipts called them, so a later rename cannot change what
     * a printed note says. RESTRICT for the same reason the inward's column is: this is part of
     * a supplier's quality history.
     */
    vendorOrgId: uuid('vendor_org_id').references(() => organizations.id, {
      onDelete: 'restrict',
    }),
    vendorName: text('vendor_name').notNull(),

    // Every NCR on the note came in for this project, or none of them did (general stock).
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'restrict' }),

    remarks: text('remarks'),

    /**
     * Where the carton goes and where it leaves from, frozen when the note is issued in the
     * `addresses` row's shape (read back through `toAddressSnapshot`), for the reason the vendor
     * name is: editing an address tomorrow must not change what a printed note says.
     *
     * Vendor: the address its shipment left from, else its registered address, else its default
     * billing profile. Sender: the receiving warehouse, else its plant, else our registered
     * address, else our default billing profile. Null when none exists — a supplier who is not
     * on the platform has no address with us, and the page leaves lines to write it by hand.
     */
    vendorAddressSnapshot: jsonb('vendor_address_snapshot'),
    senderAddressSnapshot: jsonb('sender_address_snapshot'),

    // The creator's name is stamped as well as their membership, because it is printed on the
    // note and a document must keep saying who issued it after the membership is gone.
    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      {
        onDelete: 'set null',
      },
    ),
    createdByName: text('created_by_name').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_vendor_return_notes_org_number').on(t.orgId, t.noteNumber),
    index('idx_vendor_return_notes_org_created').on(t.orgId, t.createdAt),
    index('idx_vendor_return_notes_vendor').on(t.vendorOrgId),
  ],
);

export type VendorReturnNoteRow = typeof vendorReturnNotes.$inferSelect;
export type NewVendorReturnNoteRow = typeof vendorReturnNotes.$inferInsert;
