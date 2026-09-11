import { pgEnum } from 'drizzle-orm/pg-core';
import {
  ADDRESS_TYPES,
  BOX_BUILD_LINE_KINDS,
  CHAT_THREAD_KINDS,
  COMPONENT_PACKAGING_TYPES,
  ENRICHMENT_STATUSES,
  HSN_CODE_REASONS,
  INSTALLMENT_KINDS,
  INSTALLMENT_STATUSES,
  INVITATION_STATUSES,
  // INVOICE_STATUSES, // PHASE 2
  // INVOICE_TYPES, // PHASE 2
  LINE_TYPES,
  NUMBER_SEQUENCE_KINDS,
  OFFER_FLAGS,
  ORG_INVITE_ROLES,
  ORG_INVITE_STATUSES,
  OFFER_REASONS,
  OFFER_SOURCES,
  ORDER_STATUSES,
  PAYMENT_PROVIDERS,
  PAYMENT_STATUSES,
  PORTAL_TYPES,
  PO_PI_STATUSES,
  PROJECT_TYPES,
  RECEIPT_TYPES,
  // REFUND_STATUSES, // PHASE 2
  RELATIONSHIP_STATUSES,
  RFQ_RECIPIENT_STATUSES,
  ROLES,
  SERVICE_TYPES,
  SUBMISSION_KINDS,
  SUBMISSION_STATUSES,
} from '../../shared/constants/constants.js';

/**
 * Structural enums (part of the schema, not product-managed data). Values are
 * derived from the shared constants so the DB enum and the TS types can't drift.
 */
// Type and column share the name (`portal_type portal_type NOT NULL`) — legal, and
// it keeps the column named for what it is.
export const portalType = pgEnum('portal_type', PORTAL_TYPES);
export const roleType = pgEnum('role_type', ROLES);
export const projectType = pgEnum('project_type', PROJECT_TYPES);
export const invitationStatus = pgEnum('invitation_status', INVITATION_STATUSES);
export const relationshipStatus = pgEnum('relationship_status', RELATIONSHIP_STATUSES);
export const rfqRecipientStatus = pgEnum('rfq_recipient_status', RFQ_RECIPIENT_STATUSES);
export const chatThreadKind = pgEnum('chat_thread_kind', CHAT_THREAD_KINDS);
export const poPiStatus = pgEnum('po_pi_status', PO_PI_STATUSES);
export const orgInviteRole = pgEnum('org_invite_role', ORG_INVITE_ROLES);
export const orgInviteStatus = pgEnum('org_invite_status', ORG_INVITE_STATUSES);
export const enrichmentStatus = pgEnum('enrichment_status', ENRICHMENT_STATUSES);
export const offerReason = pgEnum('offer_reason', OFFER_REASONS);
export const offerSource = pgEnum('offer_source', OFFER_SOURCES);
export const offerFlag = pgEnum('offer_flag', OFFER_FLAGS);
export const hsnCodeReason = pgEnum('hsn_code_reason', HSN_CODE_REASONS);
// The eight categories a box build quote is priced by. A real enum, unlike
// `boxbuild_sections.section` beside it, because this set is what the platform bills for:
// every member becomes an order_items row, and a ninth is a commercial decision rather
// than a form gaining a tab. See BOX_BUILD_LINE_KINDS for the full argument.
export const boxBuildLineKind = pgEnum('box_build_line_kind', BOX_BUILD_LINE_KINDS);
// Roll-up state of a fab quote run. A real enum (unlike the fab option sets, which are
// Zod-only): this is a state machine the code branches on, not a product-managed list.

// --- Payments & commerce ---
export const paymentProvider = pgEnum('payment_provider', PAYMENT_PROVIDERS);
export const paymentStatus = pgEnum('payment_status', PAYMENT_STATUSES);
export const orderStatus = pgEnum('order_status', ORDER_STATUSES);
export const installmentStatus = pgEnum('installment_status', INSTALLMENT_STATUSES);
export const installmentKind = pgEnum('installment_kind', INSTALLMENT_KINDS);
export const lineType = pgEnum('line_type', LINE_TYPES);
export const serviceType = pgEnum('service_type', SERVICE_TYPES);
export const receiptType = pgEnum('receipt_type', RECEIPT_TYPES);
// --- PAYMENTS PHASE 2 (invoice / refund enums) — re-enable later ---
// export const invoiceType = pgEnum('invoice_type', INVOICE_TYPES);
// export const invoiceStatus = pgEnum('invoice_status', INVOICE_STATUSES);
// export const refundStatus = pgEnum('refund_status', REFUND_STATUSES);
// --- end PHASE 2 ---
export const addressType = pgEnum('address_type', ADDRESS_TYPES);
export const numberSequenceKind = pgEnum('number_sequence_kind', NUMBER_SEQUENCE_KINDS);

// --- Inventory ---
// The physical form a component is supplied in (cut tape, reel, tray…). Stock and price
// hang off it, so it is a column — and a closed one, since an unrecognised form is a value
// nothing can price or reorder from.
export const componentPackaging = pgEnum(
  'component_packaging',
  COMPONENT_PACKAGING_TYPES,
);

// --- Submissions (consult / feedback) ---
export const submissionKind = pgEnum('submission_kind', SUBMISSION_KINDS);
export const submissionStatus = pgEnum('submission_status', SUBMISSION_STATUSES);
