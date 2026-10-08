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
  0.4, 0.6, 0.8, 1.0, 1.2, 1.6, 2.0, 2.5, 3.0, 3.2, 3.5, 4.0, 4.5,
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
  1: { length: 606, width: 510 },
  2: { length: 670, width: 600 },
  4: { length: 663, width: 593 },
  // 6 and above share a limit.
  6: { length: 656, width: 586 },
};

/**
 * FR-4 rules as JLCPCB publishes them, enforced in fr4Rules (fr4.schema.ts) and mirrored by
 * the frontend's `pcbMaterials.config.ts`.
 */

/** The smallest FR-4 board side, in mm, at every layer count. */
export const FR4_MIN_DIMENSION_MM = 3;

/**
 * Thicknesses offered per layer count: 2.5 mm and up is 12+ layers only, and 0.4 / 0.6 mm
 * are 2 layers only. Counts not listed (12–32) take 0.8 mm and up.
 */
export const FR4_THICKNESS_BY_LAYERS: Record<number, readonly number[]> = {
  1: [0.8, 1.0, 1.2, 1.6, 2.0],
  2: [0.4, 0.6, 0.8, 1.0, 1.2, 1.6, 2.0],
  4: [0.8, 1.0, 1.2, 1.6, 2.0],
  6: [0.8, 1.0, 1.2, 1.6, 2.0],
  8: [0.8, 1.0, 1.2, 1.6, 2.0],
  10: [0.8, 1.0, 1.2, 1.6, 2.0],
};
export const FR4_THICKNESS_12_PLUS = PCB_THICKNESS_FR4.filter((t) => t >= 0.8);

/** Thin cores are capped smaller than the layer-count limit, in mm per side. */
export const FR4_THIN_CORE_CAPS = [
  // 0.4 mm is capped like 0.6 mm: JLCPCB publishes no larger size for it.
  { thicknesses: [0.4, 0.6], maxMm: 100 },
  { thicknesses: [0.8, 1.0], maxMm: 300 },
] as const;

/** HASL is not offered from this many layers up; ENIG only. */
export const FR4_MIN_LAYERS_WITHOUT_HASL = 6;

/** Impedance control needs this many layers. */
export const FR4_MIN_LAYERS_FOR_IMPEDANCE = 4;

/** Gold fingers need both board sides at least this long, in mm. */
export const FR4_GOLD_FINGERS_MIN_MM = 50;

/** Castellated holes and edge plating need both board sides at least this long, in mm. */
export const FR4_EDGE_FEATURE_MIN_MM = 10;

/**
 * A 1-layer board has non-plated holes only. The via covering the schema defaults to is
 * the only one accepted there — anything else implies plated vias.
 */
export const FR4_SINGLE_LAYER_VIA_COVERING = 'tented';

/** Outer copper above 2 oz (2.5 / 3.5 / 4.5) is offered on these layer counts only. */
export const FR4_HEAVY_COPPER_LAYERS: readonly number[] = [2];
export const FR4_STANDARD_OUTER_COPPER_MAX_OZ = 2;

/** 0.4 mm boards: ENIG only, and JLCPCB cannot panelise them. */
export const FR4_THINNEST_MM = 0.4;

/** OSP is not offered on single-sided FR-4, nor with these edge processes. */
export const FR4_OSP_MIN_LAYERS = 2;

/** Backdrill removes via stubs in a multilayer stack-up, so needs 4+ layers. */
export const FR4_MIN_LAYERS_FOR_BACKDRILL = 4;

/**
 * Aerospace and medical boards: JLCPCB selects the 4-wire Kelvin test on every layer count
 * from 2 up, and FR4 Tg155 as well on 4 and 6 layers.
 */
export const FR4_STRICT_PRODUCT_TYPES: readonly FabProductType[] = [
  'aerospace',
  'medical',
];
export const FR4_STRICT_KELVIN_MIN_LAYERS = 2;
export const FR4_STRICT_TG155_LAYERS: readonly number[] = [4, 6];
/** FR4 Tg155 or a higher-Tg laminate (JLCPCB's form accepts TG170 for these boards too). */
export const FR4_STRICT_MATERIALS: readonly string[] = [
  'fr4_tg155',
  'nan_ya_np_155f',
  'kb_6165_tg155',
  's1000h_tg155',
  'fr4_tg170',
  'shengyi_s1000_2m_tg170',
];

/** Laminates JLCPCB certifies for multilayer (4 – 32 layer) FR-4 only (UL list). */
/** Laminates JLCPCB's form offers from 6 layers up (6 – 10, then 12 – 32). */
export const FR4_MATERIALS_6_TO_10_LAYERS: readonly string[] = [
  'fr4_tg155',
  'fr4_tg170',
  'shengyi_s1000_2m_tg170',
];
export const FR4_MATERIALS_12_PLUS_LAYERS: readonly string[] = [
  'fr4_tg170',
  'shengyi_s1000_2m_tg170',
];

/** From 6 layers JLCPCB fills vias (free); tented and plugged are not offered. */
export const FR4_FILLED_VIA_MIN_LAYERS = 6;
export const FR4_FILLED_VIA_COVERINGS: readonly string[] = [
  'epoxy_filled_capped',
  'copper_paste_filled_capped',
];

/** Copper core (JLCPCB): black silkscreen on a white mask, white on a black mask. */
export const COPPER_CORE_SILKSCREEN_BY_MASK: Record<string, string> = {
  white: 'black',
  black: 'white',
};

/** Flex: 4-layer boards are 25 µm PI only; transparent (PET) boards take a transparent coverlay. */
export const FLEX_SUBSTRATES_4_LAYER: readonly string[] = ['dielectric_25um'];
export const FLEX_COVERLAY_COLOR_BY_SUBSTRATE: Record<string, string> = {
  transparent: 'transparent',
};
/** The copper the coverlay rule assumes when copper is left blank (the quote mapper's default). */
export const FLEX_DEFAULT_COPPER_OZ = 1;

/** Flex stiffeners (JLCPCB), thickness in mm. Recorded for the fab line; not sent to the quote. */
export const FLEX_STIFFENER_THICKNESS_MM: Record<string, readonly number[]> = {
  stiffener_pi: [0.1, 0.15, 0.2, 0.225, 0.25],
  stiffener_fr4: [0.1, 0.2, 0.4, 0.6, 0.8, 1.0, 1.2, 1.6],
  stiffener_stainless_steel: [0.1, 0.2, 0.3],
};
export const FLEX_STIFFENER_TYPES = [
  'stiffener_pi',
  'stiffener_fr4',
  'stiffener_stainless_steel',
] as const;
export const FLEX_ADHESIVE_TAPES = [
  'tape_3m_9077',
  'tape_3m_468',
  'tape_tesa_8854',
] as const;

export const FR4_MULTILAYER_ONLY_MATERIALS: readonly string[] = [
  'nan_ya_np_155f',
  'kb_6165_tg155',
  'shengyi_s1000_2m_tg170',
];

/** Aluminum panelised by the customer is capped tighter than a single board. */
export const ALUMINUM_PANEL_MAX_MM = 450;

/** Aluminum (JLCPCB): black silkscreen on a white mask, white on a black mask. */
export const ALUMINUM_SILKSCREEN_BY_MASK: Record<string, string> = {
  white: 'black',
  black: 'white',
};

/** Aluminum gold fingers need both board sides at least this long, in mm (as FR-4). */
export const ALUMINUM_GOLD_FINGERS_MIN_MM = 50;

/** Flex finished thicknesses per layer count, every substrate together (JLCPCB). */
export const FLEX_THICKNESS_BY_LAYERS: Record<number, readonly number[]> = {
  1: [0.07, 0.11, 0.12, 0.14],
  2: [0.11, 0.12, 0.19, 0.2, 0.24],
  4: [0.2, 0.25, 0.3, 0.35, 0.4, 0.45],
};

/** Flex thicknesses each substrate offers, per layer count (JLCPCB). */
export const FLEX_THICKNESS_BY_SUBSTRATE: Record<
  string,
  Record<number, readonly number[]>
> = {
  dielectric_25um: { 1: [0.07, 0.11], 2: [0.11, 0.12, 0.2] },
  dielectric_50um: { 1: [0.12], 2: [0.19] },
  transparent: { 1: [0.14], 2: [0.24] },
};

/** Flex coverlay build per outer copper weight in oz, on 25 µm PI (JLCPCB). */
export const FLEX_COVERLAY_BY_COPPER: Record<string, string> = {
  '0.33': 'pi_12_5um_ad_15um',
  '0.5': 'pi_12_5um_ad_15um',
  '1': 'pi_25um_ad_25um',
};

/** Substrates that fix the coverlay whatever the copper; '' = no PI coverlay (PET instead). */
export const FLEX_COVERLAY_BY_SUBSTRATE: Record<string, string> = {
  dielectric_50um: 'pi_25um_ad_25um',
  transparent: '',
};

/** 0.33 oz copper needs this many layers. */
export const FLEX_THIN_COPPER_MIN_LAYERS = 2;

/** A single flex board, in mm; up to 250 × 600 mm only as a panel with rails. */
export const FLEX_SINGLE_PCB_MAX_MM = { length: 234, width: 490 } as const;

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

export const SURFACE_FINISHES_FR4 = [
  'hasl_with_lead',
  'leadfree_hasl',
  'enig',
  'osp',
] as const;
export const SURFACE_FINISHES_ALUMINUM = ['hasl_with_lead', 'leadfree_hasl'] as const;
export const SURFACE_FINISHES_OSP = ['osp'] as const;
export const SURFACE_FINISHES_ENIG = ['enig'] as const;

/** ENIG gold plating thickness, in microinches ("1 U" / "2 U"). */
export const GOLD_THICKNESSES = [1, 2] as const;

// --- Electrical & surface ---------------------------------------------------

// 2.5 – 4.5 oz are 2-layer only (FR4_HEAVY_COPPER_LAYERS).
export const COPPER_WEIGHTS_OUTER_FR4 = [1, 2, 2.5, 3.5, 4.5] as const;
export const COPPER_WEIGHTS_INNER_FR4 = [0.5, 1, 2] as const;
// JLCPCB builds Aluminum with 1 oz copper only (base-material guide).
export const COPPER_WEIGHTS_OUTER_ALUMINUM = [1] as const;
export const COPPER_WEIGHTS_OUTER_COPPER = [0.5, 1, 2] as const;
// 0.33 oz is offered on 2 and 4 layers only (FLEX_THIN_COPPER_MIN_LAYERS).
export const COPPER_WEIGHTS_OUTER_FLEX = [0.33, 0.5, 1] as const;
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

// --- API quote provider outcomes --------------------------------------------

/**
 * Why an API provider call produced no offer — stored as `fab_quote_attempts.reason` so
 * elecbits can see, per provider, why a quote run yielded nothing (instead of a silently
 * missing column in their portal).
 *
 * The terminal/transient split is meaningful to the provider client (jlcpcb.api.ts retries
 * only the transient ones): `rate_limited`, `timeout`, and `server_error` are transient;
 * `auth_error`, `invalid_params`, `credentials_missing`, and `no_price` are terminal —
 * retrying the same spec would fail the same way.
 */
export const FAB_QUOTE_FAILURE_REASONS = [
  'credentials_missing', // no API keys configured for this provider on this deployment
  'auth_error', // 401/403 — the provider rejected our keys
  'rate_limited', // 429 — transient
  'invalid_params', // the provider rejected the board spec (terminal)
  'timeout', // the request timed out (transient)
  'server_error', // network error / 5xx (transient)
  'no_price', // 200, but no parseable price in the payload
] as const;
export type FabQuoteFailureReason = (typeof FAB_QUOTE_FAILURE_REASONS)[number];
