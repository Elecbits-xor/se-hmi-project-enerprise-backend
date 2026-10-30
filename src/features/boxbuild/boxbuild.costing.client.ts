import type { BoxBuildLineKind, Currency } from '../../shared/constants/constants.js';
import { MAX_AMOUNT_PAISE, toPaise } from '../../shared/helpers/money.js';
import {
  COSTING_CATEGORY_KEYS,
  toCategoryCosts,
  type CostingCategoryKey,
  type CostingResult,
  type CostingSheetData,
} from './boxbuild.costing.engine.js';
import { quotedUnitPaise } from './boxbuild.quotes.pricing.js';

/**
 * Customer-facing money for a costing sheet — pure, and the ONE rule by which a sheet's float
 * USD build-up becomes the 2dp prices a customer is shown. The offer lines a send writes, the
 * client terms stored beside them, the preview and the `categoryTieOut` check all come from
 * here, so they agree to the paisa (or cent).
 *
 * Per category: `sourcedUnit = round(categoryCost × currencyFactor × 100)` minor units, rounded
 * half away from zero once (`Math.round`); then the quote lines' own rule
 * `quotedUnit = sourcedUnit + round_half_up(sourcedUnit × marginBps / 10000)` with
 * `marginBps = round(profitPct × 10000)`. A SKU's unit price is the sum of its eight quoted
 * units, and its contract value that unit price × volume. NRE is already a price: each amount is
 * rounded once and summed.
 */

/** 1 for a USD quote; the sheet's OWN rate for INR, so a sheet quoted in rupees uses the rate its
 *  rate card was costed at rather than whatever the market did since. */
export const currencyFactorOf = (data: CostingSheetData, currency: Currency): number =>
  currency === 'INR' ? data.inputs.fxInrPerUsd : 1;

/** The sheet's profit as the basis points a quote sub-line carries. */
export const marginBpsOf = (data: CostingSheetData): number =>
  Math.round(data.inputs.profitPct * 10_000);

/** A non-negative float amount in minor units (cents or paise), rounded once; null when it is
 *  not a number a money column could hold. */
const toMinorUnits = (amount: number): bigint | null => {
  const minor = Math.round(amount * 100);
  if (!Number.isSafeInteger(minor) || minor < 0) return null;
  const value = BigInt(minor);
  return value <= MAX_AMOUNT_PAISE ? value : null;
};

export type ClientCategoryPrice = {
  /** What the offer sub-line records as the vendor's unit cost. */
  sourcedUnit: bigint;
  /** What the customer pays per unit for this category. */
  quotedUnit: bigint;
};

export type ClientSheetPricing = {
  /** False when some figure would not fit a money column; the caller refuses the sheet. */
  fits: boolean;
  marginBps: number;
  volume: number;
  categories: Record<CostingCategoryKey, ClientCategoryPrice>;
  unitPrice: bigint;
  contractValue: bigint;
  nre: { item: string; amount: bigint; status: string }[];
  nreTotal: bigint;
};

/**
 * A sheet's customer prices in minor units of the quote currency. `result` is the engine's
 * calculation of `data` (the stored one — the recompute check is what proves it still matches).
 */
export const priceSheetForClient = (
  data: CostingSheetData,
  result: CostingResult,
  currencyFactor: number,
): ClientSheetPricing => {
  const marginBps = marginBpsOf(data);
  const costs = toCategoryCosts(result.summary);
  let fits = true;
  const minor = (amount: number): bigint => {
    const value = toMinorUnits(amount);
    if (value === null) {
      fits = false;
      return 0n;
    }
    return value;
  };

  const categories = {} as Record<CostingCategoryKey, ClientCategoryPrice>;
  let unitPrice = 0n;
  for (const key of COSTING_CATEGORY_KEYS) {
    const sourcedUnit = minor(costs[key] * currencyFactor);
    const quotedUnit = quotedUnitPaise(sourcedUnit, marginBps);
    categories[key] = { sourcedUnit, quotedUnit };
    unitPrice += quotedUnit;
  }

  const volume = data.inputs.volume;
  const contractValue = unitPrice * BigInt(volume);
  const nre = data.nreLines.map((line) => ({
    item: line.item,
    amount: minor(line.amountUsd * currencyFactor),
    status: line.status,
  }));
  const nreTotal = nre.reduce((total, line) => total + line.amount, 0n);

  return {
    fits: fits && contractValue <= MAX_AMOUNT_PAISE && nreTotal <= MAX_AMOUNT_PAISE,
    marginBps,
    volume,
    categories,
    unitPrice,
    contractValue,
    nre,
    nreTotal,
  };
};

/**
 * The categories a send would write at nothing over a price someone typed by hand: every sheet
 * prices the category at 0, while the offer's saved line for it charges something. A send writes
 * such a category with no working, so without this the hand price would vanish from the
 * customer's quote unnoticed.
 *
 * None while the offer still carries client terms: its lines are then exactly what the last send
 * wrote (a hand-saved category clears the terms), so a zero now is the sheets' own change.
 */
export const handPricedLineKinds = (input: {
  /** The categories the project buys — the ones a send writes. */
  lineKinds: readonly BoxBuildLineKind[];
  priced: readonly Pick<ClientSheetPricing, 'categories'>[];
  savedLines: readonly { lineKind: BoxBuildLineKind; totalQuotedAmount: string }[];
  offerIsFromCosting: boolean;
}): BoxBuildLineKind[] => {
  if (input.offerIsFromCosting) return [];
  const charged = new Set(
    input.savedLines
      .filter((line) => toPaise(line.totalQuotedAmount) > 0n)
      .map((line) => line.lineKind),
  );
  return input.lineKinds.filter(
    (kind) =>
      charged.has(kind) &&
      input.priced.every((pricing) => pricing.categories[kind].sourcedUnit === 0n),
  );
};
