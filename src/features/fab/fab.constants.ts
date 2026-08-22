/**
 * Option sets for the New PCB Fabrication form, one section per block below.
 *
 * Lives in the feature, not in `shared/constants`, because nothing outside fabrication
 * reads it: ~200 lines of pure fabrication data that changes for its own reasons (a vendor
 * adds a solder-mask colour). The shared file is for vocabulary several features must
 * agree on — identity, projects, commerce — and this never was.
 *
 * Everything here is enforced by **Zod at the boundary**, not by a pg enum: the
 * values live inside jsonb groups on `fab_projects`, and a vendor revising an
 * option list must be a data change, not a migration. The two exceptions that ARE
 * columns (`base_material`, `build_type`) are still plain `text` for the same
 * reason — see docs/15 §3.1.
 *
 * Values are snake_case, like every other option set in this repo. The vendor's own
 * display strings ("HASL(with lead)", "Not Accept") are NOT stored — they belong to
 * the vendor mapper, which needs the exact label for JLCPCB's `configOptionShow`.
 * Keeping them out of the database means a JLCPCB relabel doesn't rewrite our rows,
 * and a second vendor gets its own label table instead of a data migration.
 *
 * The option lists themselves are ported from the reference platform's Zod schemas
 * (`platform-v2/src/schemas/jlcpcb/*` and `src/constants/jlcpcb/constants.ts`), which
 * are authoritative where they disagree with the form (docs/15 §4.1).
 */

// --- Materials & build ------------------------------------------------------

/**
 * The six substrates. This is the discriminant for the whole request (docs/15 §4.0):
 * every other section's shape is chosen by it.
 */
export const BASE_MATERIALS = [
  'fr4',
  'aluminum',
  'copper',
  'flex',
  'rogers',
  'ptfe_teflon',
] as const;
export type BaseMaterial = (typeof BASE_MATERIALS)[number];

/** Production stage. Shared vocabulary with PCB assembly's `build_type`. */
export const BUILD_TYPES = ['prototype', 'pilot', 'production'] as const;
export type BuildType = (typeof BUILD_TYPES)[number];

export const FAB_PRODUCT_TYPES = [
  'industrial_consumer_electronics',
  'aerospace',
  'medical',
] as const;
export type FabProductType = (typeof FAB_PRODUCT_TYPES)[number];

// --- Board geometry, per material -------------------------------------------
// Layer counts and thicknesses are numeric option sets, not ranges: a board is
// manufacturable at 1.6mm or 2.0mm, never at 1.7mm.

export const LAYERS_FR4 = [
  1, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30, 32,
] as const;
export const LAYERS_ALUMINUM = [1] as const;
export const LAYERS_COPPER = [1] as const;
export const LAYERS_FLEX = [1, 2, 4] as const;
export const LAYERS_ROGERS = [2] as const;
export const LAYERS_TEFLON = [2] as const;

export const PCB_THICKNESS_FR4 = [
  0.6, 0.8, 1.0, 1.2, 1.6, 2.0, 2.5, 3.0, 3.2, 3.5, 4.0, 4.5,
] as const;
export const PCB_THICKNESS_ALUMINUM = [1.0, 1.2, 1.6] as const;
// 0.4 is deliberately absent: JLCPCB silently rewrites it to 0.6, so offering it
// would quote a board we never asked for. Not offered rather than corrected.
export const PCB_THICKNESS_COPPER = [0.6, 0.8, 1.0, 1.2, 1.6] as const;
export const PCB_THICKNESS_FLEX = [
  0.07, 0.11, 0.12, 0.14, 0.19, 0.2, 0.24, 0.25, 0.3, 0.35, 0.4, 0.45,
] as const;
export const PCB_THICKNESS_ROGERS = [0.51, 0.76, 1.52] as const;
export const PCB_THICKNESS_TEFLON = [0.76, 1.52] as const;

/**
 * Maximum board dimensions for FR-4, keyed by layer count — the panel a fab line can
 * run gets slightly larger with more layers. Enforced as a cross-field rule because
 * the limit depends on `layers` (see fab.rules.ts).
 */
export const FR4_MAX_DIMENSIONS_MM: Record<number, { length: number; width: number }> = {
  1: { length: 602, width: 506 },
  2: { length: 600, width: 500 },
  4: { length: 663, width: 593 },
  // 6 and above share a limit.
  6: { length: 656, width: 586 },
};

/** Aluminum panelised by the customer is capped tighter than a single board. */
export const ALUMINUM_PANEL_MAX_MM = 450;

/** Quantities are sold in multiples of this — a partial panel isn't orderable. */
export const PCB_QUANTITY_MULTIPLE = 5;

// --- Material type (laminate grade) -----------------------------------------

export const MATERIAL_TYPES_FR4 = [
  'fr4_tg135',
  'fr4_tg155',
  'nan_ya_np_140f',
  'kb6164_tg135',
  'nan_ya_np_155f',
  'kb_6165_tg155',
  's1141_tg140',
  's1000h_tg155',
  'fr4_tg170',
  'shengyi_s1000_2m_tg170',
] as const;
export type MaterialTypeFr4 = (typeof MATERIAL_TYPES_FR4)[number];

export const MATERIAL_TYPES_ROGERS = ['ro4350b'] as const;

export const MATERIAL_TYPES_TEFLON = [
  'zyf300ca_p',
  'zyf300ca_c',
  'zyf265d',
  'zyf255da',
] as const;

// --- Surface finish ---------------------------------------------------------

export const SURFACE_FINISHES_FR4 = ['hasl_with_lead', 'leadfree_hasl', 'enig'] as const;
export const SURFACE_FINISHES_ALUMINUM = ['hasl_with_lead', 'leadfree_hasl'] as const;
export const SURFACE_FINISHES_OSP = ['osp'] as const;
export const SURFACE_FINISHES_ENIG = ['enig'] as const;

/** ENIG gold plating thickness, in microinches ("1 U" / "2 U"). */
export const GOLD_THICKNESSES = [1, 2] as const;

// --- Electrical & surface ---------------------------------------------------

export const COPPER_WEIGHTS_OUTER_FR4 = [1, 2] as const;
export const COPPER_WEIGHTS_INNER_FR4 = [0.5, 1, 2] as const;
export const COPPER_WEIGHTS_OUTER_ALUMINUM = [1, 2] as const;
export const COPPER_WEIGHTS_OUTER_COPPER = [0.5, 1, 2] as const;
export const COPPER_WEIGHTS_OUTER_FLEX = [0.5, 1] as const;
export const COPPER_WEIGHTS_OUTER_ROGERS = [1, 2] as const;
export const COPPER_WEIGHTS_OUTER_TEFLON = [1, 2] as const;

export const PCB_COLORS_FR4 = [
  'green',
  'red',
  'yellow',
  'blue',
  'white',
  'black',
  'purple',
] as const;
export const PCB_COLORS_WHITE_BLACK = ['white', 'black'] as const;
export const PCB_COLORS_ROGERS = ['green', 'purple'] as const;
export const PCB_COLORS_GREEN = ['green'] as const;

export const SILKSCREEN_COLORS_WHITE_BLACK = ['white', 'black'] as const;
export const SILKSCREEN_COLORS_WHITE = ['white'] as const;

// Flex-only construction. The coverlay is the flexible equivalent of solder mask, so
// Flex has a coverlay colour where every other material has a pcb colour.
export const COVERLAY_COLORS = ['yellow', 'black', 'white', 'transparent'] as const;
export const COVERLAY_THICKNESSES = ['pi_12_5um_ad_15um', 'pi_25um_ad_25um'] as const;
export const SUBSTRATE_TYPES = [
  'dielectric_25um',
  'dielectric_50um',
  'transparent',
] as const;
export const COPPER_TYPES = ['electro_deposited'] as const;
export const EMI_SHIELDING_FILMS = [
  'without',
  'both_sides_black_18um',
  'single_side_black_18um',
] as const;

// --- Vias & drill structure -------------------------------------------------

export const VIA_COVERINGS_FR4 = [
  'tented',
  'untented',
  'plugged',
  'epoxy_filled_capped',
  'copper_paste_filled_capped',
] as const;
export const VIA_COVERINGS_BASIC = ['tented', 'untented'] as const;

export const VIA_PLATING_METHODS = [
  'not_specified',
  'conductive_adhesive',
  'horizontal_electroless_copper_plating',
] as const;

export const MIN_VIA_HOLE_SIZES = [
  'd0_3mm_p0_4_0_45mm',
  'd0_25mm_p0_35_0_4mm',
  'd0_2mm_p0_3_0_35mm',
  'd0_15mm_p0_25_0_3mm',
] as const;

// --- Edge & mechanical features ---------------------------------------------

export const BEVELING_ANGLES = ['none', '30', '45'] as const;
/** How many board edges carry castellated holes. */
export const CASTELLATED_EDGE_COUNTS = [1, 2, 3, 4] as const;
export const PRESS_FIT_HOLE_OPTIONS = ['none', 'tolerance_0_05mm'] as const;
/** Flex gold-finger plating thickness, in millimetres. */
export const GOLD_FINGER_THICKNESS_MM = { min: 0.1, max: 1.0 } as const;

// --- Testing, quality & identification --------------------------------------

export const ELECTRICAL_TESTS_FULL_ONLY = ['flying_probe_fully'] as const;
export const ELECTRICAL_TESTS_ALL = [
  'not_test',
  'flying_probe_random',
  'flying_probe_fully',
] as const;

/**
 * How thoroughly the board is electrically verified. Distinct from `electricalTest`
 * above, which is the *kind* of test — this is JLCPCB's own coverage parameter and
 * the only one of the two the vendor API actually accepts.
 */
export const FLYING_PROBE_TESTS = [
  'no_test',
  'sample_test',
  'full_test',
  'fixture_test',
] as const;

export const APPEARANCE_QUALITIES = ['ipc_class_2', 'superb_quality'] as const;
export const APPEARANCE_QUALITIES_IPC2_ONLY = ['ipc_class_2'] as const;

export const INSPECTION_REPORTS_FR4 = [
  'none',
  'final_inspection',
  'reliability_test',
  'electrical_test',
  'microsection_analysis',
  'rohs_test',
  'nickel_corrosion_test',
  'sem_inspection',
  'ionic_contamination_test',
] as const;
export const INSPECTION_REPORTS_ALUMINUM = [
  'none',
  'final_inspection',
  'electrical_test',
  'rohs_test',
] as const;

export const SILKSCREEN_TECHNOLOGIES = [
  'ink_jet_printing',
  'high_precision_printing',
  'easyeda_multi_color',
  'hd_exposure',
] as const;

export const BOARD_OUTLINE_TOLERANCES = ['regular_0_2mm', 'precision_0_1mm'] as const;

// --- Packaging & handling ---------------------------------------------------

export const BOX_TYPES = ['blank_box', 'with_company_logo'] as const;
export type BoxType = (typeof BOX_TYPES)[number];

/**
 * How the boards arrive. "Panel by Elecbits" exists in the reference's non-vendor
 * schema but has no JLCPCB equivalent and no agreed meaning for a quote, so it is
 * deliberately absent (docs/15 §11.1 Q6).
 */
export const DELIVERY_FORMATS = ['single_pcb', 'panel_by_customer'] as const;
export type DeliveryFormat = (typeof DELIVERY_FORMATS)[number];

export const X_OUT_BOARD_OPTIONS = ['accept', 'not_accept'] as const;

/**
 * What the vendor prints on the board to identify the order.
 * `2d_barcode_serial_number` is offered only on Copper and Flex — and note it has no
 * JLCPCB service-code mapping yet, so the mapper must refuse it rather than send an
 * undefined parameter (docs/15 §11.2 Q6b).
 */
export const MARK_ON_PCB_OPTIONS = [
  'remove_mark',
  'order_number',
  'order_number_specify_position',
] as const;
export const MARK_ON_PCB_OPTIONS_WITH_BARCODE = [
  ...MARK_ON_PCB_OPTIONS,
  '2d_barcode_serial_number',
] as const;

export const SHIPPING_SPEEDS = ['standard', 'express'] as const;
export type ShippingSpeed = (typeof SHIPPING_SPEEDS)[number];

// --- Quoting ----------------------------------------------------------------

/**
 * Where a fab price came from. Open TEXT in the database (not a pg enum) for the
 * same reason as `supplier_offers.source`: adding a provider should be a data change
 * plus a mapper, never a migration. `vendor` means an organization in this system
 * quoted it — see `fab_vendor_quotes.quoted_by_org_id`.
 */
export const FAB_QUOTE_SOURCES = ['jlcpcb', 'nextpcb', 'pcbway', 'vendor'] as const;
export type FabQuoteSource = (typeof FAB_QUOTE_SOURCES)[number];

/** Only these are fetched over an API; `vendor` prices are submitted by a person. */
export const FAB_API_QUOTE_SOURCES = ['jlcpcb', 'nextpcb', 'pcbway'] as const;
export type FabApiQuoteSource = (typeof FAB_API_QUOTE_SOURCES)[number];

/**
 * Roll-up state of a quote run, across every source attempted:
 *   pending   — at least one source is still outstanding (a vendor RFQ awaiting reply)
 *   completed — every source answered with a price
 *   partial   — some priced, some failed
 *   failed    — nothing priced
 * A real pg enum: this is a state machine, not a product-managed option list.
 */
export const FAB_QUOTE_STATUSES = ['pending', 'completed', 'partial', 'failed'] as const;
export type FabQuoteStatus = (typeof FAB_QUOTE_STATUSES)[number];

/**
 * Why a source produced no price. NULL on a priced row. Mirrors OFFER_REASONS: the
 * distinction that matters is terminal vs transient, because only transient failures
 * are worth re-quoting automatically.
 *   invalid_params      — the vendor rejected the board spec itself — terminal
 *   no_price            — answered, but quoted nothing orderable — terminal
 *   credentials_missing — this deployment has no credentials for the provider — terminal
 *   auth_error          — credentials rejected — transient (they may be fixed)
 *   rate_limited        — 429 — transient
 *   server_error        — provider 5xx — transient
 *   timeout             — no response in time — transient
 */
export const FAB_QUOTE_FAILURE_REASONS = [
  'invalid_params',
  'no_price',
  'credentials_missing',
  'auth_error',
  'rate_limited',
  'server_error',
  'timeout',
] as const;
export type FabQuoteFailureReason = (typeof FAB_QUOTE_FAILURE_REASONS)[number];
