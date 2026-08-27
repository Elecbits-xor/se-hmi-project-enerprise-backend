/**
 * The translation layer between what we store and what JLCPCB expects.
 *
 * We persist snake_case values (`not_accept`, `blank_box`, `hasl_with_lead`); JLCPCB's
 * API wants either an integer code or its own English display string. Keeping that
 * mapping HERE, rather than storing JLC's strings in the database, means:
 *
 *   - a JLCPCB relabel is a change to this file, not a data migration;
 *   - a second vendor gets its own label table without touching stored projects;
 *   - the stored project reads as the customer's choice, not as one vendor's vocabulary.
 *
 * Every table is `Partial`-free on purpose: a missing key is a compile error, so adding
 * an option to fab.constants.ts forces its vendor translation to be supplied too.
 */

// --- Integer-coded parameters -----------------------------------------------

export const PLATE_TYPE: Record<string, number> = {
  fr4: 1,
  aluminum: 2,
  copper: 4,
  rogers: 5,
  ptfe_teflon: 6,
  flex: 7,
};

export const PCB_COLOR_CODE: Record<string, number> = {
  green: 0,
  red: 1,
  yellow: 2,
  blue: 3,
  white: 4,
  black: 5,
  purple: 6,
};

export const SURFACE_FINISH_CODE: Record<string, number> = {
  hasl_with_lead: 0,
  leadfree_hasl: 1,
  enig: 2,
  osp: 3,
};

export const VIA_COVERING_CODE: Record<string, number> = {
  tented: 1,
  untented: 2,
  plugged: 3,
  epoxy_filled_capped: 4,
  copper_paste_filled_capped: 5,
};

/**
 * JLCPCB accepts exactly two markings on the calculate endpoint. Probed against the live
 * API, which answers `2909 Mark on PCB option only supports 'Remove Mark' and '2D barcode'`
 * for everything else:
 *
 *     1 = Remove Mark      4 = 2D barcode
 *     0, 2, 3, 5           rejected
 *
 * Both order-number variants are therefore ABSENT rather than mapped. They used to map to
 * 2, which JLCPCB refuses -- and since `order_number` was also the schema default, the
 * ordinary request that never mentions this field could not be priced at all.
 *
 * `2d_barcode_serial_number` maps to 4. It used to be omitted on the belief that JLCPCB
 * published no code for it; the probe shows 4 is accepted, so the one option that was
 * refused is the one that actually works.
 *
 * A value missing here is refused by the mapper, not silently swapped for `remove_mark`:
 * a board marked other than as ordered is a different board.
 */
export const MARK_ON_PCB_CODE: Record<string, number> = {
  remove_mark: 1,
  '2d_barcode_serial_number': 4,
};

export const FLYING_PROBE_TEST_CODE: Record<string, number> = {
  no_test: 0,
  sample_test: 1,
  full_test: 2,
  fixture_test: 6,
};

// --- serviceConfigVos entries -----------------------------------------------
// These travel as { serviceConfigCode, serviceConfigShow, configOptionShow } triples,
// where configOptionShow is JLCPCB's own label for the chosen option.

export const SERVICE_CODES = {
  boardOutlineTolerance: { code: 'BOT', label: 'Board Outline Tolerance' },
  edgePlating: { code: 'ME_TR', label: 'Edge Plating' },
  ulMarking: { code: 'UL', label: 'UL Marking' },
  fourWireKelvinTest: { code: '4WKT', label: '4-Wire Kelvin Test' },
  paperBetweenPcb: { code: 'PPBP', label: 'Paper between PCBs' },
  appearanceQuality: { code: 'AQ', label: 'Appearance Quality' },
  silkscreenTechnology: { code: 'SI_TE', label: 'Silkscreen Technology' },
  xOutBoard: { code: 'OU_BO', label: 'X-out board' },
  packageBox: { code: 'PK_BOX', label: 'Package Box' },
  inspectionReport: { code: 'IR', label: 'Inspection Report' },
  thermalConductivity: { code: 'TH_CO', label: 'Thermal Conductivity' },
  breakDownVoltage: { code: 'BR_VO', label: 'Breakdown Voltage' },
  backdrill: { code: 'BKDG', label: 'Backdrill' },
  materialType: { code: 'FT155', label: 'Material Type' },
  highFrequencyMaterialType: { code: 'HFMT', label: 'Material Type' },
  coverlayColor: { code: 'PCYB', label: 'Coverlay Color' },
  coverlayThickness: { code: 'CTC', label: 'Coverlay Thickness' },
  substrateType: { code: 'ST', label: 'Substrate Type' },
  copperType: { code: 'CT', label: 'Copper Type' },
  copperStructure: { code: 'CS', label: 'Direct Heatsink' },
  emiShieldingFilm: { code: 'ESF', label: 'EMI Shielding Film' },
  minViaHoleSize: { code: 'mvhc', label: 'Min via hole size/diameter' },
  viaPlatingMethod: { code: 'VAPG', label: 'Via Plating Method' },
  pressFitHole: { code: 'PTH', label: 'Press-Fit Hole' },
  confirmProductionFile: { code: 'CPF', label: 'Confirm Production file' },
} as const;

export type ServiceConfigKey = keyof typeof SERVICE_CODES;

/**
 * JLCPCB's OWN default for each optional process, in our vocabulary.
 *
 * An option sitting at its default is a no-op on the wire: probed one at a time, every value
 * below returned the baseline price unchanged. Sending them is not merely wasteful, it is
 * what breaks boards -- JLCPCB's 1-layer and 8-layer tiers accept NO process options at all
 * and cannot tell "asked for the default" from "asked for something", so a payload of
 * fourteen defaults is refused where an empty one prices. See docs/16-jlcpcb-fixes.md Fix 3.
 *
 * `packageBox` is the subtle one. Unlike the rest it is NOT a no-op -- omitting it prices
 * 0.75 lower than "Blank box", so JLCPCB's default packaging is something else. It is still
 * listed here, because `blank_box` is our own schema default rather than anything the
 * customer picked: sending it charged every quote 0.75 for a box nobody asked for, and on a
 * 0.6mm board at 1 or 4 layers it was the single option that sank the whole quote.
 */
export const JLCPCB_DEFAULT_OPTION = {
  paperBetweenPcbs: false,
  edgePlating: false,
  backdrill: false,
  pressFitHole: 'none',
  fourWireKelvinTest: false,
  ulMarking: false,
  confirmProductionFile: false,
  appearanceQuality: 'ipc_class_2',
  xOutBoard: 'accept',
  boardOutlineTolerance: 'regular_0_2mm',
  minViaHoleSize: 'd0_3mm_p0_4_0_45mm',
  viaPlatingMethod: 'not_specified',
  silkscreenTechnology: 'ink_jet_printing',
  materialTypeFr4: 'fr4_tg135',
  boxType: 'blank_box',
} as const;

export const APPEARANCE_QUALITY_LABEL: Record<string, string> = {
  ipc_class_2: 'IPC Class 2 Standard',
  superb_quality: 'Superb Quality',
};

export const SILKSCREEN_TECHNOLOGY_LABEL: Record<string, string> = {
  ink_jet_printing: 'Ink-jet Printing Silkscreen',
  high_precision_printing: 'High-precision Printing Silkscreen',
  easyeda_multi_color: 'EasyEDA multi-color silkscreen',
  hd_exposure: 'High-definition Exposure Silkscreen',
};

export const X_OUT_BOARD_LABEL: Record<string, string> = {
  accept: 'Accept',
  not_accept: 'Not Accept',
};

export const BOX_TYPE_LABEL: Record<string, string> = {
  blank_box: 'Blank box',
  with_company_logo: 'With Company Logo',
};

export const BOARD_OUTLINE_TOLERANCE_LABEL: Record<string, string> = {
  regular_0_2mm: '±0.2mm(Regular)',
  precision_0_1mm: '±0.1mm(Precision)',
};

export const MIN_VIA_HOLE_SIZE_LABEL: Record<string, string> = {
  d0_3mm_p0_4_0_45mm: '0.3mm/(0.4/0.45mm)',
  d0_25mm_p0_35_0_4mm: '0.25mm/(0.35/0.4mm)',
  d0_2mm_p0_3_0_35mm: '0.2mm/(0.3/0.35mm)',
  d0_15mm_p0_25_0_3mm: '0.15mm/(0.25/0.3mm)',
};

export const VIA_PLATING_METHOD_LABEL: Record<string, string> = {
  not_specified: 'Not Specified',
  conductive_adhesive: 'Conductive Adhesive',
  horizontal_electroless_copper_plating: 'Horizontal Electroless Copper Plating',
};

export const PRESS_FIT_HOLE_LABEL: Record<string, string> = {
  none: 'No',
  tolerance_0_05mm: 'Yes (Tolerance +/- 0.05mm)',
};

export const INSPECTION_REPORT_LABEL: Record<string, string> = {
  none: 'No',
  final_inspection: 'Final Inspection Report',
  reliability_test: 'Reliability Test Report',
  electrical_test: 'Electrical Test Report',
  microsection_analysis: 'Microsection Analysis Report',
  rohs_test: 'ROHS Test Report',
  nickel_corrosion_test: 'Nickel Corrosion Test Report',
  sem_inspection: 'SEM Inspection Report',
  ionic_contamination_test: 'Ionic Contamination Test Report',
};

export const MATERIAL_TYPE_FR4_LABEL: Record<string, string> = {
  fr4_tg135: 'FR4 TG135',
  fr4_tg155: 'FR4 TG155',
  nan_ya_np_140f: 'Nan Ya NP-140F',
  kb6164_tg135: 'KB6164-TG135',
  nan_ya_np_155f: 'Nan Ya NP-155F',
  kb_6165_tg155: 'KB-6165-TG155',
  s1141_tg140: 'S1141 TG140',
  s1000h_tg155: 'S1000H TG155',
  fr4_tg170: 'FR4 TG170',
  shengyi_s1000_2m_tg170: 'Shengyi S1000-2M-TG170',
};

export const MATERIAL_TYPE_ROGERS_LABEL: Record<string, string> = {
  ro4350b: 'RO4350B(Dk=3.48,Df=0.0037)',
};

export const MATERIAL_TYPE_TEFLON_LABEL: Record<string, string> = {
  zyf300ca_p: 'ZYF300CA-P(Dk=3.0,Df=0.0018)',
  zyf300ca_c: 'ZYF300CA-C(Dk=2.94,Df=0.0016)',
  zyf265d: 'ZYF265D(Dk=2.65,Df=0.0019)',
  zyf255da: 'ZYF255DA(Dk=2.55,Df=0.0018)',
};

export const COVERLAY_COLOR_LABEL: Record<string, string> = {
  yellow: 'Yellow',
  black: 'Black',
  white: 'White',
  transparent: 'Transparent',
};

export const COVERLAY_THICKNESS_LABEL: Record<string, string> = {
  pi_12_5um_ad_15um: 'PI:12.5um/AD:15um',
  pi_25um_ad_25um: 'PI:25um/AD:25um',
};

export const SUBSTRATE_TYPE_LABEL: Record<string, string> = {
  dielectric_25um: '25µm dielectric thickness',
  dielectric_50um: '50µm dielectric thickness',
  transparent: 'Transparent',
};

export const COPPER_TYPE_LABEL: Record<string, string> = {
  electro_deposited: 'Electro-deposited',
};

export const EMI_SHIELDING_FILM_LABEL: Record<string, string> = {
  without: 'Without',
  both_sides_black_18um: 'Both sides ( Black ,18um )',
  single_side_black_18um: 'Single side ( Black ,18um )',
};

/**
 * Material constants JLCPCB expects but the customer never chooses — they are facts
 * about how a substrate is built (docs/15 §4.5). Supplied here rather than stored on
 * every project row.
 */
export const MATERIAL_CONSTANTS = {
  aluminum: { thermalConductivity: '1W', breakDownVoltage: '3000V' },
  copper: { thermalConductivity: '380W', copperStructure: 'Direct Heatsink' },
} as const;
