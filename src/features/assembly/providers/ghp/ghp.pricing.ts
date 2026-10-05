import type { AssemblyComponentCountBucket } from '../../../../shared/constants/constants.js';
import { toDecimal } from '../../../../shared/helpers/money.js';
import type { CreateAssemblyProjectInput } from '../../assembly.schema.js';

/**
 * GHP's instant assembly quote: a simple rate card applied to what the customer declared.
 *
 * GHP is elecbits' own factory, so there is no vendor API to call. The shape follows how
 * contract manufacturers publicly price PCBA: a one-time setup per assembled side, plus a
 * per-solder-joint charge that is far cheaper for machine-placed SMT than for hand-soldered
 * through-hole. The rupee figures are placeholders to tune here once GHP confirms its rates.
 *
 * Components, bare boards and freight are not priced here. Money is integer paise and leaves as
 * 2dp rupee strings; margin is applied later by the offer pricer.
 */

export type GhpCostLine = {
  label: string;
  quantity: number;
  /** Rupees per unit, 2dp. */
  unitCost: string;
  /** A one-time charge, so `quantity` is 1. */
  amortization: boolean;
};

export type GhpQuoteResult =
  | { ok: true; boardsCount: number; lines: GhpCostLine[] }
  | { ok: false; reason: 'component_count_missing' };

// A band is priced at its upper bound, so an instant quote never undercharges.
const PARTS_PER_BUCKET: Record<AssemblyComponentCountBucket, number> = {
  none: 0,
  '<50': 50,
  '50-100': 100,
  '100-300': 300,
  '200-500': 500,
  '500+': 800,
};

// The form asks for parts, but labour is paid per joint (an SMD pad or a THT hole).
const SMD_JOINTS_PER_PART = 3;
const THT_JOINTS_PER_PART = 4;

const SETUP_PER_SIDE_PAISE = 2_000_00n; // programming, stencil, first article
const SMT_PER_JOINT_PAISE = 15n;
const THT_PER_JOINT_PAISE = 140n; // hand soldering is ~10x machine placement
const XRAY_PER_BOARD_PAISE = 50_00n;

type ComponentCount =
  CreateAssemblyProjectInput['assemblyConfiguration']['smdComponentCount'];

const partsFrom = (count: ComponentCount): number | undefined =>
  count === undefined
    ? undefined
    : count.bucket === 'custom'
      ? count.count
      : PARTS_PER_BUCKET[count.bucket];

/** Quote an assembly project at GHP's rate card. Pure: same input, same quote. */
export const priceGhpAssembly = (input: CreateAssemblyProjectInput): GhpQuoteResult => {
  const config = input.assemblyConfiguration;
  const boards = config.boardsCount;

  const smdParts =
    config.assemblyType === 'tht_only' ? 0 : partsFrom(config.smdComponentCount);
  const thtParts =
    config.assemblyType === 'smt_only' ? 0 : partsFrom(config.thtComponentCount);
  // A count the assembly type needs but the customer left blank can't be guessed safely.
  if (smdParts === undefined || thtParts === undefined) {
    return { ok: false, reason: 'component_count_missing' };
  }

  const sides = config.assemblySide === 'both' ? 2n : 1n;
  const candidates: { label: string; perUnit: bigint; oneTime: boolean }[] = [
    { label: 'Setup', perUnit: SETUP_PER_SIDE_PAISE * sides, oneTime: true },
    {
      label: 'SMT assembly',
      perUnit: BigInt(smdParts * SMD_JOINTS_PER_PART) * SMT_PER_JOINT_PAISE,
      oneTime: false,
    },
    {
      label: 'THT assembly',
      perUnit: BigInt(thtParts * THT_JOINTS_PER_PART) * THT_PER_JOINT_PAISE,
      oneTime: false,
    },
    {
      label: 'X-ray inspection',
      perUnit: config.bga.present ? XRAY_PER_BOARD_PAISE : 0n,
      oneTime: false,
    },
  ];

  const lines = candidates
    .filter((c) => c.perUnit > 0n)
    .map((c) => ({
      label: c.label,
      quantity: c.oneTime ? 1 : boards,
      unitCost: toDecimal(c.perUnit),
      amortization: c.oneTime,
    }));

  return { ok: true, boardsCount: boards, lines };
};
