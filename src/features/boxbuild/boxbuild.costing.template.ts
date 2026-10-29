/**
 * The base template a new costing sheet starts from: the commercial inputs, rupee rate card,
 * bare-PCB calculator and conversion stations of the Elecbits box build quote template
 * (SE_ET6G2_7in_PRO_BoxBuild_Quote_Y1), with the one bare-board line every sheet needs.
 *
 * The stations are the template's assembly and test line as written: a preparer starting a new
 * SKU edits cycle times and drops what the product does not use, which is quicker and safer than
 * rebuilding the line from nothing. The BOM, NRE, cost-down and open items belong to the product
 * the template was priced for, so they start empty; a sheet for a similar SKU starts as a copy of
 * an existing sheet instead.
 */
import type { CostingSheetData, CostingStation } from './boxbuild.costing.engine.js';

export const COSTING_TEMPLATE_KEY = 'boxbuild-costing-v1';

// The template workbook's Conversion stations, copied into every new sheet (see above).
const TEMPLATE_STATIONS: CostingStation[] = [
  {
    id: 'ST-1',
    name: 'ST1 Touch screen sub-assembly (MES/RFID start)',
    mode: 'Manual',
    cycleTimeSec: 90,
    timeBasis: 'EST',
    operators: 1,
    costType: 'labour',
    operations:
      'MES: select model (first fixture RFID-cleared at model changeover); load 7in bracket on track fixture with white fixing block; apply 4 dust strips (LCD foam) long-short-short-long, narrow edge first; scan TP barcode, peel adhesive liner, bond TP to bracket routing TP cable through bracket; fit TP assy into PRO front cover, fold cable under product, tape cable; press yellow Manual button (auto transfer)',
    equipment:
      'RFID line pallet + MES; Thanos product fixing block; Honeywell 1900GHD scanner; red pen (no screwing on 7in at ST1)',
    controls:
      'Dust strips: all 4 applied, no overlap, not beyond bracket edge, gap <1 mm (dust protection); do not touch gold fingers or pull TP cable; TP glass must not be damaged; ESD',
    source: 'WI-ME-02687 ST1; WI-ME-02688 ST1',
  },
  {
    id: 'ST-2',
    name: 'ST2 LCD and overlay assembly (clean cell)',
    mode: 'Manual',
    cycleTimeSec: 100,
    timeBasis: 'EST',
    operators: 1,
    costType: 'labour',
    operations:
      'Confirm MES lights (previous green / this red); scan LCD barcode, peel LCD film, blow clean with ionizing air gun, insert LCD on dust-strip side (non-clip end first, then snap into clips); peel TP protective film, ionize, apply PRO overlay; tape TP cable to LCD back; place face-down on rear fixture, lock fixing blocks, press Manual',
    equipment:
      "Ionizing air gun; local clean booth/laminar bench recommended (SE spec line clean level stated as '1000K class'); Honeywell 1900GHD; rear fixture with fixing blocks",
    controls:
      'Key QC point: no foreign matter/spots between TP/LCD/overlay; do not touch inner LCD/TP surfaces; do not press hard on LCD (spread clips, press lightly); do not miss TP film removal; ESD',
    source: 'WI-ME-02687 ST2; WI-ME-02688 ST2; Thanos Hi-pot/Convert spec section 3.1',
  },
  {
    id: 'ST-3',
    name: 'ST3 Front-cover auto-screw (pass-through for 7in)',
    mode: 'Auto',
    cycleTimeSec: 0,
    timeBasis: 'EST',
    operators: 0,
    costType: 'labour',
    operations:
      'Screw machine (MTFocus6000 + VisualPro) drives front-cover screws for 12in (2) and 15in (10) only; JBS gives no 7in positions so 7in transits',
    equipment:
      'Vision-guided auto screw machine with torque collection screen (Wuxi); not required for 7in at Elecbits',
    controls:
      'Torque 0.5 +/-0.05 Nm (OWS 0.45-0.55 Nm); NG screws (red/yellow) reworked at ST4',
    source: 'WI-ME-02687 ST3; WI-ME-02688 ST3',
  },
  {
    id: 'ST-4',
    name: 'ST4 PCBA on bracket / screw rework (rework only for 7in)',
    mode: 'Manual',
    cycleTimeSec: 0,
    timeBasis: 'EST',
    operators: 0,
    costType: 'labour',
    operations:
      '15in only: PCBA onto bracket + TP cable. For 7in: manual re-drive of ST7 rear-cover NG screws at red/yellow marks after Reset+Start releases fixture',
    equipment:
      'Torque screwdriver M3 (OWS 0.45-0.55 Nm; JBS 0.4 +/-0.05 Nm - conflicting; ST3/ST7 text says use 0.5 Nm driver)',
    controls:
      'Check screw-machine screen for NG positions; replace or re-drive abnormal screws',
    source: 'WI-ME-02687 ST4; WI-ME-02688 ST4',
  },
  {
    id: 'ST-5',
    name: 'ST5 PCBA auto-screw (pass-through for 7in)',
    mode: 'Auto',
    cycleTimeSec: 0,
    timeBasis: 'SE doc',
    operators: 0,
    costType: 'labour',
    operations: "15in only: 6x HUA27546; JBS: 'Other sizes pass the station directly'",
    equipment: 'Auto screw machine (15in only); not required for 7in',
    controls: 'Torque 0.3 +/-0.05 Nm; NG rework at ST6',
    source: 'WI-ME-02688 ST5',
  },
  {
    id: 'ST-6',
    name: 'ST6 Rear cover assembly (light guide, PCBA, cables, battery)',
    mode: 'Manual',
    cycleTimeSec: 115,
    timeBasis: 'EST',
    operators: 1,
    costType: 'labour',
    operations:
      'Fit 7in light guide in front-cover assy; place PRO rear cover on table; scan PCBA barcode, spread clips and snap PCBA into rear cover; drive 2x HUA27546 M2.5x6 self-tapping; join to front-cover assy, plug TP and LCD cables, red witness line on each cable/connector; close rear cover; CR battery into PRO holder (+ up) and insert in rear-cover slot; place on rear fixture, press Manual',
    equipment:
      'Electric torque screwdriver M2.5 0.3 +/-0.05 Nm (OWS 0.25-0.35 Nm); Honeywell 1900GHD; red pen; rear fixture',
    controls:
      'Gold fingers fully inserted, no tilt, red line to confirm; do not press on components when snapping PCBA; battery + side up and fully seated; cables seated in slots; ESD (PCBA)',
    source: 'WI-ME-02687 ST6; WI-ME-02688 ST6',
  },
  {
    id: 'ST-7',
    name: 'ST7 Rear-cover auto-screw',
    mode: 'Manual (torque e-driver at Elecbits volume)',
    cycleTimeSec: 30,
    timeBasis: 'EST',
    operators: 1,
    costType: 'labour',
    operations:
      'Screw machine drives 4x HUA22911 (M3x8 self-tapping) on 7in; operator fills feeder (e-stop first), monitors torque screen; NG -> Reset/Start, discharge, rework at ST4',
    equipment:
      'Auto screw machine with camera + torque monitoring (MTFocus6000 + VisualPro). Elecbits low-volume alternative: torque-controlled e-driver 0.5 Nm with screw counter (~35 s manual)',
    controls:
      'Torque 0.5 +/-0.05 Nm (OWS 0.45-0.55 Nm); green OK / red NG / yellow not driven; different screw boxes - do not mix',
    source: 'WI-ME-02687 ST7; WI-ME-02688 ST7',
  },
  {
    id: 'ST-8',
    name: 'ST8 Product label',
    mode: 'Manual',
    cycleTimeSec: 20,
    timeBasis: 'EST',
    operators: 1,
    costType: 'labour',
    operations:
      'Take label from printer, apply inside label recess on rear; check print (broken lines, missing print) and content; hand to hi-pot, press Manual',
    equipment: 'Zebra 110xi4 600 dpi label printer',
    controls: 'Label inside frame/recess; print quality and content check',
    source: 'WI-ME-02687 ST8; WI-ME-02688 ST8',
  },
  {
    id: 'ST-9',
    name: 'Station 9 Hi-pot + FG-level function test',
    mode: 'Auto (manual load)',
    cycleTimeSec: 70,
    timeBasis: 'SE doc',
    operators: 1,
    costType: 'test',
    operations:
      'Load unit in 1-cavity fixture, insert test USB drive, close top cover; tester: barcode/MES traceability, boot (BOOTINGOK via RS232 within 60 s), system ID, test-FW version, ICT/FVT/burn-in flag check, RS232 control lines, RS422/485, Ethernet ping, insulation test, write result to UUT and MES; open cover, unload',
    equipment:
      'SPEA universal HMI tester S410 or T100S with hi-pot/IR meter (meter model not stated); 4.3/7/10in hi-pot fixture; UPS + 24 V supply; INGUN probes; scanner',
    controls:
      "Spec 3.3.5 7in 1 cavity: handling+boot 5+30, hipot 7, system ID 3, FW ver 5, result check 5, RS232 5, RS485/422 5, Eth 5 = 70 s. Insulation >=10 Mohm at 500 Vdc for 2 s, G1 (24V+0V shorted) vs G2 (PE/FG). Product rating AC 1000 V 20 mA 1 min charging-FG (design spec, not line test). Golden PASS/FAIL samples each shift and fixture change (Thanos 7in PF-01 PASS, PF-02 'Resistance fail') - testing blocked until done. Hi-pot rework max 2x per PCBA then scrap. Changeover 5 min. ESD wrist strap",
    source:
      'Thanos FG level Hi-pot test spec V04 sections 3.1.2.3/3.2/3.3.5; WI-TM-00510; WI-TM-00511; WI-ME-02688 rework flow',
  },
  {
    id: 'ST-10',
    name: 'Station 10 FCT1 (first 1,000 pcs only)',
    mode: 'Auto (manual load)',
    cycleTimeSec: 5,
    timeBasis: 'SE doc (72.5 s on first 1,000 units only, averaged over Year-1)',
    operators: 1,
    costType: 'test',
    operations:
      'Wipe screen with lint-free cloth; insert USB drive, load into 2-cavity fixture, close cover, insert Mini-USB; S410 tests automatically; unload',
    equipment:
      'SPEA S410/T100S universal HMI tester; 7in 2-cavity FCT fixture; Aurora test software',
    controls:
      '145 s per 2-cavity cycle = 72.5 s/unit; changeover 5 min; golden PASS/FAIL samples each shift and fixture change (WI sample table has no 7in Thanos FCT sample - SE to supply); buzzer fail -> check ambient noise and retest; ESD',
    source: 'Thanos FCT spec (caller-provided); WI-TM-00512; WI-TM-00513',
  },
  {
    id: 'ST-11',
    name: 'Burn-in / aging - load/unload handling (chamber cost on Summary)',
    mode: 'Batch',
    cycleTimeSec: 30,
    timeBasis: 'EST',
    operators: 1,
    costType: 'labour',
    operations:
      'Load units on aging carts and connect 24 V; thermal cycle RT -> 0 C hold 10 min -> 50 C hold 10 min, 2 cycles for new products; unload',
    equipment: 'Thermal cycling chamber 0-50 C + aging carts with 24 V supply',
    controls:
      '30 s = per-unit handling. Chamber time per batch EST 90-120 min incl. ramps; fails go to MES rework flow',
    source: 'Aging WI (caller-provided); WI-ME-02688 rework flow',
  },
  {
    id: 'ST-12',
    name: 'Station 10 FCT2 (post-aging)',
    mode: 'Auto (manual load)',
    cycleTimeSec: 72.5,
    timeBasis: 'SE doc',
    operators: 1,
    costType: 'test',
    operations:
      'Same as FCT1: wipe screen, USB drive, load 2-cavity fixture, Mini-USB, auto test, unload',
    equipment: 'SPEA S410/T100S; 7in 2-cavity FCT fixture',
    controls: 'Same golden-sample and 5 min changeover rules as FCT1',
    source: 'Thanos FCT spec (caller-provided); WI-TM-00512; WI-TM-00513',
  },
  {
    id: 'ST-13',
    name: 'Station 12 OS convert + welcome-screen vision check',
    mode: 'Auto (manual load)',
    cycleTimeSec: 140,
    timeBasis: 'SE doc',
    operators: 1,
    costType: 'test',
    operations:
      'Open fixture, load unit, connect 24 V power, RS232 comms cable and USB drive; close cover, scan barcode (green light); MES checks previous station; press Start: boot, OS convert (0x93 welcome-data version check, 0x94 convert, wait INSTALL SUCCESS), camera checks welcome screen (3 check points ~50 s after boot); result to MES',
    equipment:
      'Convert/vision station: PC + NI LabVIEW + Schneider M200 PLC + digital camera + RS232 adapter + USB host/device converter; Festo pneumatics; fixture 900x600x500 mm, <20 kg; INGUN probes; scanner',
    controls:
      "Spec 3.3.5: handling 5 + boot 40 + convert 90 + vision 5 = 140 s (vision step alone 5 s); BOOTINGOK within 60 s else stop; golden samples each shift and fixture change (Thanos-Vision 7in-01 fail, 7in-02 PASS); changeover 5 min; JBS lists '<2'' per manual step",
    source:
      'Thanos FG level convert station spec V04 sections 3.2/3.1.2.3/3.1.2.4/3.3.5; WI-TM-00514; WI-TM-00515',
  },
  {
    id: 'ST-14',
    name: 'ST13 Gasket, final visual, protective film, bag',
    mode: 'Manual',
    cycleTimeSec: 70,
    timeBasis: 'EST',
    operators: 1,
    costType: 'labour',
    operations:
      'Scan product (MES lights needed materials); fit 7in sealing ring on bottom (narrow edge up); inspect front/overlay, sides (connectors no tilt/offset), rear (no missing screws, label position); shake for loose screws; peel overlay film and apply product protective film; insert in bag',
    equipment: 'Honeywell 1900GHD scanner; MES pick-to-light; packing bench',
    controls:
      'Sealing ring not upside down; no scratches/stains; overlay correctly applied; gloves',
    source: 'WI-ME-02687 ST13; WI-ME-02688 ST13',
  },
  {
    id: 'ST-15',
    name: 'ST14 Boxing, accessories, labels, master carton',
    mode: 'Manual',
    cycleTimeSec: 80,
    timeBasis: 'EST',
    operators: 1,
    costType: 'labour',
    operations:
      'Fold unit box, insert bottom liner; product + power terminal + 7in screw bag, top liner; 2 manuals + warning sheet (Pro-face) scanned against product QR; close box, apply unit label; seal with wide clear tape; master carton 6 pcs/S03 with auto-printed master label',
    equipment: 'Honeywell 1900GHD; Toshiba B-462-TS22 label printer; tape dispenser',
    controls:
      'Pro-face product must not use Schneider-logo master cartons; manuals scanned against QR; gloves (cuts); safety shoes',
    source: 'WI-ME-02687 ST14; WI-ME-02688 ST13',
  },
  {
    id: 'ST-16',
    name: 'Rework (offline)',
    mode: 'Manual',
    cycleTimeSec: 10,
    timeBasis: 'EST',
    operators: 1,
    costType: 'labour',
    operations:
      'MES rework screen: scan product, replace TP/LCD/PCBA and scan in the new part; remove battery when changing PCBA; check PCBA spring clips for deformation; ST7 screw NG re-driven at ST4',
    equipment: 'ESD rework bench; torque drivers 0.3 / 0.5 Nm; scanner',
    controls:
      '10 s = average allowance per unit (EST ~3% rework); hi-pot PCBA rework max 2 times then scrap PCBA',
    source: 'WI-ME-02688 rework flow',
  },
  {
    id: 'ST-17',
    name: 'Shift start / model changeover',
    mode: 'Manual',
    cycleTimeSec: 15,
    timeBasis: 'EST',
    operators: 1,
    costType: 'labour',
    operations:
      'Golden PASS/FAIL samples on hi-pot, FCT and vision each shift and each fixture change; MES model select + RFID clear of first fixture; swap screw feeder; adjust fixing blocks',
    equipment: 'Golden sample set per series; check sheets (monthly)',
    controls:
      '15 s = ~900 s per shift spread over 60 units (EST). Test fixture changeover 5 min each (SE spec); mass production only when sample results match labels; mismatch reported to line leader',
    source: 'WI-TM-00510/00512/00514; WI-ME-02688 ST1; Hi-pot and convert specs 3.3.5',
  },
];

export const createCostingTemplateData = (): CostingSheetData => ({
  inputs: {
    volume: 14543,
    purchaseLot: 3650,
    fxInrPerUsd: 95,
    landedCostPct: 0.03,
    materialOverheadPct: 0.04,
    profitPct: 0.08,
    smtPerPadInr: 0.1,
    bgaPerDeviceInr: 5,
    doubleSidedPerBoardInr: 6,
    thtPerPinInr: 0.6,
    aoiXrayPerBoardInr: 10,
    programmingTestPerBoardInr: 45,
    depanelPerBoardInr: 6,
    labourPerMinuteInr: 6,
    testStationPerMinuteInr: 10,
    agingPerUnitInr: 25,
    pcbLayers: 6,
    pcbLengthMm: 170,
    pcbWidthMm: 76.4,
    pcbPanelLossPct: 0.15,
    pcbPricePerM2Usd: 190,
  },
  bomLines: [
    {
      id: 'PCB-1',
      section: 'pcba',
      lineNo: '1',
      partNo: '',
      description: 'Bare PCB',
      category: 'PCB',
      package: '',
      mount: '',
      qtyPerUnit: 1,
      make: '',
      mpn: '',
      refDes: '',
      padsPerPart: 0,
      pinsPerPart: 0,
      unitPriceUsd: 0,
      priceBreak: '',
      priceSource: 'PCB calculator (Summary inputs)',
      priceStatus: 'estimate',
      statusLabel: 'Estimate - PCB calculator',
      attritionPct: 0.01,
      notes: '',
      isBarePcb: true,
    },
  ],
  stations: TEMPLATE_STATIONS.map((station) => ({ ...station })),
  nreLines: [],
  costDown: [],
  openItems: [],
});
