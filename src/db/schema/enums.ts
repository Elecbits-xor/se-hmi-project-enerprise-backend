import { pgEnum } from 'drizzle-orm/pg-core';
import {
  ADDRESS_TYPES,
  ASSEMBLY_QUOTE_SOURCES,
  BOX_BUILD_LINE_KINDS,
  CHAT_THREAD_KINDS,
  COMPONENT_PACKAGING_TYPES,
  CONTAINER_STATUSES,
  EMAIL_DELIVERY_STATUSES,
  ENRICHMENT_STATUSES,
  FAB_QUOTE_SOURCES,
  GRN_STATUSES,
  HSN_CODE_REASONS,
  INSTALLMENT_KINDS,
  INSTALLMENT_STATUSES,
  INVITATION_STATUSES,
  INWARD_DISCREPANCY_CATEGORIES,
  INWARD_DISCREPANCY_STATUSES,
  INWARD_DOCUMENT_KINDS,
  INWARD_PACKAGE_CONDITIONS,
  INWARD_PHOTO_KINDS,
  INWARD_VEHICLE_TYPES,
  INWARD_KINDS,
  INWARD_SOURCES,
  INWARD_STATUSES,
  // INVOICE_STATUSES, // PHASE 2
  // INVOICE_TYPES, // PHASE 2
  LINE_TYPES,
  MATERIAL_KINDS,
  NOTIFICATION_TYPES,
  NUMBER_SEQUENCE_KINDS,
  ORG_CODE_SEQUENCE_KINDS,
  OFFER_FLAGS,
  ORG_INVITE_ROLES,
  ORG_INVITE_STATUSES,
  OFFER_REASONS,
  OFFER_PROVIDER_SOURCES,
  OFFER_SOURCES,
  ORDER_CLOSED_REASONS,
  ORDER_FULFILMENT_STATUSES,
  ORDER_PAYMENT_STATUSES,
  ORDER_RELEASE_RULES,
  ORDER_STATUSES,
  PAYMENT_PROVIDERS,
  PLANT_STATUSES,
  PAYMENT_STATUSES,
  PORTAL_TYPES,
  PROJECT_LINK_STATUSES,
  PO_PI_STATUSES,
  PROJECT_TYPES,
  RECEIPT_TYPES,
  // REFUND_STATUSES, // PHASE 2
  RELATIONSHIP_STATUSES,
  RFQ_RECIPIENT_STATUSES,
  SERVICE_TYPES,
  DELIVERY_CHALLAN_PURPOSES,
  SHIPMENT_DOCUMENT_KINDS,
  SHIPMENT_DOCUMENT_SOURCES,
  SHIPMENT_EVENT_SOURCES,
  SHIPMENT_ITEM_RESOLUTIONS,
  SHIPMENT_STATUSES,
  SHIPMENT_TRACKING_STATUSES,
  SHIPMENT_TRANSPORT_MODES,
  SHIPMENT_TYPES,
  STORAGE_LOCATION_STATUSES,
  SUBMISSION_STATUSES,
  UNITS_OF_MEASURE,
  PACKAGING_STATUSES,
  BIN_PURPOSES,
  ITEM_STATUSES,
  ITEM_TRACKING_METHODS,
  LOT_KINDS,
  MATERIAL_CATEGORY_STATUSES,
  MATERIAL_ITEM_TYPES,
  STORAGE_RULE_MODES,
  LOT_STATUSES,
  QUALITY_STATES,
  STOCK_RESERVATION_ACTIONS,
  STOCK_RESERVATION_STATUSES,
  ROHS_STATUSES,
  STOCK_SOURCE_KINDS,
  STOCK_TRANSACTION_KINDS,
  CATALOGUE_KINDS,
  CATALOGUE_REQUEST_STATUSES,
  DOCUMENT_KIND_STATUSES,
  MSL_LEVEL_STATUSES,
  ORG_TERMS_KINDS,
  ORG_TERMS_STATUSES,
  UOM_CATEGORIES,
  UOM_STATUSES,
  VENDOR_RETURN_NOTE_TYPES,
  VENDOR_VERIFICATION_STAGES,
  WAREHOUSE_STATUSES,
} from '../../shared/constants/constants.js';

/**
 * Structural enums (part of the schema, not product-managed data). Values are
 * derived from the shared constants so the DB enum and the TS types can't drift.
 */
// Type and column share the name (`portal_type portal_type NOT NULL`) — legal, and
// it keeps the column named for what it is.
export const portalType = pgEnum('portal_type', PORTAL_TYPES);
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
// Which distributor a category belongs to. Only the two whose APIs report categories, so a value
// here always has a catalogue to come from.
export const distributorCategorySource = pgEnum(
  'distributor_category_source',
  OFFER_PROVIDER_SOURCES,
);
export const fabQuoteSource = pgEnum('fab_quote_source', FAB_QUOTE_SOURCES);
export const assemblyQuoteSource = pgEnum(
  'assembly_quote_source',
  ASSEMBLY_QUOTE_SOURCES,
);
export const offerFlag = pgEnum('offer_flag', OFFER_FLAGS);
export const hsnCodeReason = pgEnum('hsn_code_reason', HSN_CODE_REASONS);
export const projectLinkStatus = pgEnum('project_link_status', PROJECT_LINK_STATUSES);
// The eight categories a box build quote is priced by. A real enum, unlike
// `boxbuild_sections.section` beside it, because this set is what the platform bills for:
// every member becomes an order_items row, and a ninth is a commercial decision rather
// than a form gaining a tab. See BOX_BUILD_LINE_KINDS for the full argument.
export const boxBuildLineKind = pgEnum('box_build_line_kind', BOX_BUILD_LINE_KINDS);
// Roll-up state of a fab quote run. A real enum (unlike the fab option sets, which are
// Zod-only): this is a state machine the code branches on, not a product-managed list.

// A state machine the review queue filters and the vendor gate branches on — a real enum.
export const vendorVerificationStage = pgEnum(
  'vendor_verification_stage',
  VENDOR_VERIFICATION_STAGES,
);

// --- Payments & commerce ---
export const paymentProvider = pgEnum('payment_provider', PAYMENT_PROVIDERS);
export const paymentStatus = pgEnum('payment_status', PAYMENT_STATUSES);
export const orderStatus = pgEnum('order_status', ORDER_STATUSES);
// The two axes split out of `order_status` (docs/28 §3.1). Separate types, not a rewrite of
// `order_status`: Postgres cannot remove the money values already in that type, so the honest
// move is to stop writing them and let each axis own its own enum.
export const orderPaymentStatus = pgEnum('order_payment_status', ORDER_PAYMENT_STATUSES);
export const orderFulfilmentStatus = pgEnum(
  'order_fulfilment_status',
  ORDER_FULFILMENT_STATUSES,
);
// When goods may leave relative to money (D3) and why an order ended (§13.0 J).
export const orderReleaseRule = pgEnum('order_release_rule', ORDER_RELEASE_RULES);
export const orderClosedReason = pgEnum('order_closed_reason', ORDER_CLOSED_REASONS);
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

// --- Dispatch ---
// The consignment's lifecycle: who may act next. Real enums, both of them — a shipment is a
// state machine the code branches on at every transition.
export const shipmentStatus = pgEnum('shipment_status', SHIPMENT_STATUSES);
// Where the box is, as the carrier last reported. Separate from the lifecycle because it moves
// on its own while `status` sits at `dispatched`; every provider's vocabulary is normalised
// onto this one before it is stored.
export const shipmentTrackingStatus = pgEnum(
  'shipment_tracking_status',
  SHIPMENT_TRACKING_STATUSES,
);
export const shipmentEventSource = pgEnum(
  'shipment_event_source',
  SHIPMENT_EVENT_SOURCES,
);
// The paperwork that travels with a consignment (docs/40). Closed: each value decides which
// screen the file appears on and whether we are allowed to generate it.
export const shipmentDocumentKind = pgEnum(
  'shipment_document_kind',
  SHIPMENT_DOCUMENT_KINDS,
);
// Whether we produced the file or someone handed it to us. Only the challan is ours to issue.
export const shipmentDocumentSource = pgEnum(
  'shipment_document_source',
  SHIPMENT_DOCUMENT_SOURCES,
);
// Printed on a challan as "Challan Type": the statutory reason the goods are moving.
export const deliveryChallanPurpose = pgEnum(
  'delivery_challan_purpose',
  DELIVERY_CHALLAN_PURPOSES,
);
// National or international (docs/46). A declaration the vendor confirms, not a comparison of
// the two address snapshots' country codes — it decides which documents are legally required.
export const shipmentType = pgEnum('shipment_type', SHIPMENT_TYPES);
// How the goods travel, in the e-way bill portal's vocabulary, because that is where the value
// is legally consumed.
export const shipmentTransportMode = pgEnum(
  'shipment_transport_mode',
  SHIPMENT_TRANSPORT_MODES,
);

// What became of a rejected quantity (docs/28 D9). Closed on purpose: each value decides
// whether money still has to move, so an unrecognised one would be a liability nobody tracks.
export const shipmentItemResolution = pgEnum(
  'shipment_item_resolution',
  SHIPMENT_ITEM_RESOLUTIONS,
);

// --- Inward (receiving) ---
// The same truck as `shipment_status` above, seen from the receiving dock. A separate enum
// because the two docks answer different questions and move independently: a consignment can
// be `delivered` while its receipt is still `in_progress` in quarantine, and nothing about
// the vendor's lifecycle says whether the store has counted the cartons yet.
export const inwardStatus = pgEnum('inward_status', INWARD_STATUSES);
// Whether the receipt was raised from a dispatch or by hand at the gate. Closed: it decides
// which fields the service may trust as pre-filled, and it is what the unplanned-receipt
// report counts.
export const inwardSource = pgEnum('inward_source', INWARD_SOURCES);
// Whose material arrived, which is what decides whether it may become stock after IQC. Closed:
// free-issue material is the customer's property and must never reach `inventory_items`.
export const inwardKind = pgEnum('inward_kind', INWARD_KINDS);
// Which of the three gate papers a row is. Closed, and deliberately unlike `documents.kind`
// beside it: that column labels a library of files whose set is still being discovered, while
// this one decides whether a row may carry a document at all (see the CHECK on
// `inward_documents`) and whether the gate is allowed to save.
export const inwardDocumentKind = pgEnum('inward_document_kind', INWARD_DOCUMENT_KINDS);
// What the delivery came in, and the state of its packages, as the gate saw them.
export const inwardVehicleType = pgEnum('inward_vehicle_type', INWARD_VEHICLE_TYPES);
export const inwardPackageCondition = pgEnum(
  'inward_package_condition',
  INWARD_PACKAGE_CONDITIONS,
);
export const inwardPhotoKind = pgEnum('inward_photo_kind', INWARD_PHOTO_KINDS);
export const inwardDiscrepancyCategory = pgEnum(
  'inward_discrepancy_category',
  INWARD_DISCREPANCY_CATEGORIES,
);
export const inwardDiscrepancyStatus = pgEnum(
  'inward_discrepancy_status',
  INWARD_DISCREPANCY_STATUSES,
);
// What a received line physically is. Named without an `inward_` prefix because the GRN and IQC
// lines downstream classify the same material and must not invent a parallel vocabulary.
export const materialKind = pgEnum('material_kind', MATERIAL_KINDS);
// What a quantity counts. Unprefixed for the same reason and more strongly: every table in the
// material chain measures in these, so a second vocabulary would make quantities unaddable. An
// enum, unlike the loose `invoice_items.unit` text beside it, because a billing label can be odd
// while a receiving unit is arithmetic — see UNITS_OF_MEASURE.
export const unitOfMeasure = pgEnum('unit_of_measure', UNITS_OF_MEASURE);

// --- GRN (goods receiving note) ---
// Document lifecycle, not a workflow — three values, and `issued` is the one that matters: it is
// the point printed labels exist in the world, after which the row stops being editable.
export const grnStatus = pgEnum('grn_status', GRN_STATUSES);

// --- Submissions (feedback) ---
export const submissionStatus = pgEnum('submission_status', SUBMISSION_STATUSES);

// --- Facilities (plants, warehouses) ---
// Which per-org series a counter row belongs to — one per level of the storage tree, so a
// label's prefix says what kind of thing it names (docs/32 §2.1).
export const orgCodeSequenceKind = pgEnum(
  'org_code_sequence_kind',
  ORG_CODE_SEQUENCE_KINDS,
);
// Retirement, not deletion: a facility is referenced by stock and receiving history forever,
// so `disabled` is how a site leaves service. Two enums rather than one shared type because
// the two lifecycles will diverge — see PLANT_STATUSES.
export const plantStatus = pgEnum('plant_status', PLANT_STATUSES);
export const warehouseStatus = pgEnum('warehouse_status', WAREHOUSE_STATUSES);

// --- Storage grid (inside a warehouse) ---
// There is no `storage_location_level` enum: the level IS the table (zones, aisles, racks,
// shelves, bins), so which parents are legal is a set of real foreign keys rather than a
// value the service has to compare. See docs/32 §4.
//
// Retirement for a shelf or a bin — a damaged rack is taken out of service, never deleted,
// because stock history names it. One type across all five tables, since they all retire the
// same way.
export const storageLocationStatus = pgEnum(
  'storage_location_status',
  STORAGE_LOCATION_STATUSES,
);

// --- Containers (the movable carriers that travel through the grid) ---
// A separate type from `storage_location_status` despite holding the same two values today,
// because the two things retire for different reasons and will diverge: a bin leaves service
// when the shelving is rebuilt, a tray when it cracks. What KIND of carrier a container is is
// NOT an enum — it is a row in `packagings`, named by id. See containers.ts.
export const containerStatus = pgEnum('container_status', CONTAINER_STATUSES);

// --- Units of measure (the platform-wide UOM master) ---
// The DIMENSION a unit measures, which is what decides whether two units are even comparable —
// see UOM_CATEGORIES. Distinct from `unit_of_measure` above: that enum is the closed set of units
// the material chain currently counts in, this classifies rows in the master that supersedes it.
export const uomCategory = pgEnum('uom_category', UOM_CATEGORIES);
// Retirement, not deletion: a unit is named by orders, invoices and receipts forever, so
// `disabled` only stops NEW references.
export const uomStatus = pgEnum('uom_status', UOM_STATUSES);
// --- Catalogue requests (an org asking for a unit or a packaging the platform's lists lack) ---
// Which list is being asked about; it also decides which columns of the request apply.
export const catalogueKind = pgEnum('catalogue_kind', CATALOGUE_KINDS);
export const catalogueRequestStatus = pgEnum(
  'catalogue_request_status',
  CATALOGUE_REQUEST_STATUSES,
);

// --- Moisture sensitivity (the platform-wide MSL list) ---
// Retirement, not deletion: a component resolved to a level years ago, and that has to keep
// reading. A level is withdrawn by disabling it, which only stops NEW references.
export const mslLevelStatus = pgEnum('msl_level_status', MSL_LEVEL_STATUSES);

// --- Document kinds (the platform-wide list a file is labelled from) ---
// Retirement, not deletion, as with the lists above: every file labelled with a kind keeps its
// label after the kind is withdrawn.
export const documentKindStatus = pgEnum('document_kind_status', DOCUMENT_KIND_STATUSES);

// --- Packaging (the platform-wide packaging list) ---
// Retirement, not deletion — the same rule as a unit.
export const packagingStatus = pgEnum('packaging_status', PACKAGING_STATUSES);

// --- Inventory: the item master ---
// RoHS as a classification, not a boolean: `exempt` is a legal third answer and `unknown`
// records that somebody looked and could not find out. See ROHS_STATUSES.
export const rohsStatus = pgEnum('rohs_status', ROHS_STATUSES);
// Retirement, not deletion — an item is named by movements and lots forever. Shared by
// `item_types` and `inventory_items`, which retire for the same reason and in the same words.
export const itemStatus = pgEnum('item_status', ITEM_STATUSES);
// Whether a stock position may exist without a lot. IMMUTABLE once a movement names the
// item, and the guard tests whether a movement EXISTS rather than whether stock is above
// zero — see ITEM_TRACKING_METHODS.
export const itemTrackingMethod = pgEnum('item_tracking_method', ITEM_TRACKING_METHODS);

// --- Inventory: the stock ledger ---
// Part of the stock position GRAIN, which is what keeps rejected material visible as its own
// row instead of being subtracted from the good pile. See QUALITY_STATES.
export const qualityState = pgEnum('quality_state', QUALITY_STATES);
// A statement about the BATCH (recalled, expired), distinct from the quality state of any one
// pile of it.
export const lotStatus = pgEnum('lot_status', LOT_STATUSES);
// Purchased by us, or free-issued by the customer for their project. Ownership, not lifecycle.
export const lotKind = pgEnum('lot_kind', LOT_KINDS);
// What kind of thing a material is. Replaced the per-org `item_types` table.
export const materialItemType = pgEnum('material_item_type', MATERIAL_ITEM_TYPES);
// Retirement, not deletion: a category is printed in IPNs and named by stored materials, so
// `disabled` only stops NEW references.
export const materialCategoryStatus = pgEnum(
  'material_category_status',
  MATERIAL_CATEGORY_STATUSES,
);
// What a storage category rule says. No `inherit` value: inheriting is having no rule at all.
export const storageRuleMode = pgEnum('storage_rule_mode', STORAGE_RULE_MODES);
// Why a posting happened. On the TRANSACTION, never on a leg: a putaway is one reason and two
// legs, so a reason per leg would store it twice.
export const stockTransactionKind = pgEnum(
  'stock_transaction_kind',
  STOCK_TRANSACTION_KINDS,
);
// Which table `stock_transactions.source_id` points into. A kind+id pair rather than one FK
// per cause, because a transaction has exactly one cause and a column cannot reference five
// tables. `manual` is what makes an unsourced posting auditable rather than merely null.
export const stockSourceKind = pgEnum('stock_source_kind', STOCK_SOURCE_KINDS);
// Whether a soft reservation still holds stock. See STOCK_RESERVATION_STATUSES.
export const stockReservationStatus = pgEnum(
  'stock_reservation_status',
  STOCK_RESERVATION_STATUSES,
);
// What a change to a reservation did, for its history rows.
export const stockReservationAction = pgEnum(
  'stock_reservation_action',
  STOCK_RESERVATION_ACTIONS,
);

// --- Storage: what a bin is for ---
// A PUT-AWAY ROUTING HINT and never an eligibility input. A `quality_hold` bin does not make
// its contents ineligible — `stock_positions.quality_state` decides that alone, and inferring
// either from the other turns moving a box into a quality decision nobody made.
export const binPurpose = pgEnum('bin_purpose', BIN_PURPOSES);
// --- Terms & conditions (per-org, printed on the documents it issues) ---
// `kind` records the MEANING, not the portal it arrived through: there is a third portal
// (platform), and the portal is recoverable via the creating membership anyway. See note 59 §3.1.
export const orgTermsKind = pgEnum('org_terms_kind', ORG_TERMS_KINDS);
// Retirement, not deletion — the same rule as every other list.
export const orgTermsStatus = pgEnum('org_terms_status', ORG_TERMS_STATUSES);

// --- Vendor return notes ---
// What the note asks the vendor for. Wording on the printed page, never a stock decision.
export const vendorReturnNoteType = pgEnum(
  'vendor_return_note_type',
  VENDOR_RETURN_NOTE_TYPES,
);

// --- Notifications ---
// A queued email's outcome. Closed: the email Lambda branches on it (skips a row already
// `sent`, so a redelivered job never mails twice).
export const emailDeliveryStatus = pgEnum(
  'email_delivery_status',
  EMAIL_DELIVERY_STATUSES,
);
// A notification's display tone (success / warning / info). Closed: the client maps each value
// to an icon and colour, so an unknown one would render as nothing.
export const notificationType = pgEnum('notification_type', NOTIFICATION_TYPES);
