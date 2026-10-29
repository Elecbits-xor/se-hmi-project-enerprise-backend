import type {
  BoxBuildCostingAutoCheckKey,
  BoxBuildCostingCheckStatus,
} from '../../shared/constants/constants.js';
import {
  calculateCosting,
  type CostingBomLine,
  type CostingInputs,
  type CostingResult,
  type CostingSheetData,
  type CostingSummary,
} from './boxbuild.costing.engine.js';
import { priceSheetForClient } from './boxbuild.costing.client.js';
import type { CostingAutoCheck } from './boxbuild.costing.schema.js';

/**
 * The automatic checks on a costing sheet — pure: the sheet, the result stored at its last save
 * and the platform's USD→INR rate in, one verdict per check out, always in the same order. The
 * checker sees them as a preview (`run-checks`) and the server re-runs them at the moment of a
 * decision, so an approval is judged on the sheet as it is, never on a stale preview.
 *
 * `fail` blocks approval; `warn` is for the checker to read and accept. Everything below the
 * `recompute` check judges a FRESH calculation, so a stale stored result fails once rather than
 * misleading every other check.
 */

/** How far the stored result may sit from a fresh run before it no longer describes the sheet. */
const RECOMPUTE_TOLERANCE = 1e-6;
/** The sheet's rate may drift this far from the platform's before a checker should look at it. */
const FX_TOLERANCE = 0.05;
const MAX_ATTRITION = 0.1;
const MIN_PROFIT = 0.05;
/** The customer's category prices are rounded to the cent, so their sum may sit a few cents from
 *  the calculated unit price; more than this means the split is wrong, not the rounding. */
const TIE_OUT_TOLERANCE_USD = 0.05;
/** A detail line names at most this many rows before summarising the rest. */
const MAX_LISTED = 15;

const LABELS: Record<BoxBuildCostingAutoCheckKey, string> = {
  recompute: 'Stored figures match a fresh calculation',
  pricesPresent: 'Every line has a price',
  firmness: 'Price firmness',
  barePcb: 'One bare PCB line in the PCBA section',
  fxRate: 'FX rate close to the platform rate',
  volume: 'Volume and purchase lot',
  attrition: 'Attrition within 10%',
  rateCard: 'Rate card complete',
  conversion: 'Labour and test time present',
  margin: 'Profit margin',
  nre: 'NRE lines priced',
  openItems: 'Open items',
  categoryTieOut: 'Customer category prices add up to the unit price',
};

const RATE_CARD: { key: keyof CostingInputs; label: string }[] = [
  { key: 'smtPerPadInr', label: 'SMT per pad' },
  { key: 'bgaPerDeviceInr', label: 'BGA per device' },
  { key: 'doubleSidedPerBoardInr', label: 'Double-sided per board' },
  { key: 'thtPerPinInr', label: 'THT per pin' },
  { key: 'aoiXrayPerBoardInr', label: 'AOI / X-ray per board' },
  { key: 'programmingTestPerBoardInr', label: 'Programming and test per board' },
  { key: 'depanelPerBoardInr', label: 'Depanel per board' },
  { key: 'labourPerMinuteInr', label: 'Labour per minute' },
  { key: 'testStationPerMinuteInr', label: 'Test station per minute' },
  { key: 'agingPerUnitInr', label: 'Aging per unit' },
];

const FIRMNESS: { status: CostingBomLine['priceStatus']; label: string }[] = [
  { status: 'estimate', label: 'Estimate' },
  { status: 'budgetary', label: 'Budgetary' },
  { status: 'passThrough', label: 'Pass-through (TBQ)' },
];

const usd = (amount: number): string => `$${amount.toFixed(2)}`;
const percent = (fraction: number): string => `${(fraction * 100).toFixed(1)}%`;
const plural = (count: number, noun: string): string =>
  `${count} ${noun}${count === 1 ? '' : 's'}`;
const listOf = (items: string[]): string =>
  items.length <= MAX_LISTED
    ? items.join(', ')
    : `${items.slice(0, MAX_LISTED).join(', ')} and ${items.length - MAX_LISTED} more`;
/** How a BOM line is named to the checker: its line number, or its id when it has none. */
const lineLabel = (line: CostingBomLine): string => line.lineNo.trim() || line.id;

const outcome = (
  key: BoxBuildCostingAutoCheckKey,
  status: BoxBuildCostingCheckStatus,
  detail: string,
): CostingAutoCheck => ({ key, label: LABELS[key], status, detail });

export const runCostingChecks = (input: {
  data: CostingSheetData;
  storedResult: CostingResult;
  /** The platform's stored USD→INR rate today; null when none is stored. */
  platformFxInrPerUsd: number | null;
}): CostingAutoCheck[] => {
  const { data, storedResult, platformFxInrPerUsd } = input;
  const { inputs } = data;
  const fresh = calculateCosting(data);
  // `fresh.lines` follows `data.bomLines` one for one, in order.
  const rows = data.bomLines.map((line, index) => ({ line, priced: fresh.lines[index] }));
  const checks: CostingAutoCheck[] = [];

  // `!(<=)` rather than `>` so a figure missing from the stored result (NaN) counts as drifted.
  const drifted = (Object.keys(fresh.summary) as (keyof CostingSummary)[]).filter(
    (key) =>
      !(
        Math.abs(fresh.summary[key] - storedResult.summary?.[key]) <= RECOMPUTE_TOLERANCE
      ),
  );
  checks.push(
    drifted.length > 0
      ? outcome(
          'recompute',
          'fail',
          `Stored figures differ from a fresh calculation: ${listOf(drifted)}`,
        )
      : outcome('recompute', 'pass', 'Every summary figure matches a fresh calculation'),
  );

  const unpriced = rows.filter(
    ({ line, priced }) =>
      priced?.unitPriceUsd === 0 && line.priceStatus !== 'passThrough',
  );
  checks.push(
    unpriced.length > 0
      ? outcome(
          'pricesPresent',
          'warn',
          `${plural(unpriced.length, 'line')} priced at 0: ${listOf(unpriced.map(({ line }) => lineLabel(line)))}`,
        )
      : outcome(
          'pricesPresent',
          'pass',
          'Every line that is not pass-through has a price',
        ),
  );

  const firmness = FIRMNESS.map(({ status, label }) => {
    const matching = rows.filter(({ line }) => line.priceStatus === status);
    const value = matching.reduce(
      (total, { priced }) => total + (priced?.extUsd ?? 0),
      0,
    );
    return { label, count: matching.length, value };
  });
  const soft = firmness.filter((group) => group.count > 0);
  checks.push(
    soft.length > 0
      ? outcome(
          'firmness',
          'warn',
          soft
            .map(
              (g) => `${g.label}: ${plural(g.count, 'line')}, ${usd(g.value)} per unit`,
            )
            .join('; '),
        )
      : outcome('firmness', 'pass', 'Every line is priced from a firm source'),
  );

  const barePcbLines = data.bomLines.filter(
    (line) => line.section === 'pcba' && line.isBarePcb,
  );
  checks.push(
    barePcbLines.length === 1
      ? outcome(
          'barePcb',
          'pass',
          `Line ${lineLabel(barePcbLines[0])} is the bare board, priced by the PCB calculator at ${usd(fresh.summary.pcbUnitPriceUsd)}`,
        )
      : outcome(
          'barePcb',
          'fail',
          `The PCBA section has ${plural(barePcbLines.length, 'bare PCB line')}; exactly one is needed`,
        ),
  );

  const fx = inputs.fxInrPerUsd;
  if (fx <= 0) {
    checks.push(outcome('fxRate', 'fail', 'The sheet has no FX rate'));
  } else if (platformFxInrPerUsd === null || platformFxInrPerUsd <= 0) {
    checks.push(
      outcome('fxRate', 'warn', `No platform USD→INR rate to compare ₹${fx} against`),
    );
  } else {
    const gap = Math.abs(fx - platformFxInrPerUsd) / platformFxInrPerUsd;
    const detail = `Sheet ₹${fx} per USD, platform ₹${platformFxInrPerUsd} (${percent(gap)} apart)`;
    checks.push(outcome('fxRate', gap > FX_TOLERANCE ? 'warn' : 'pass', detail));
  }

  if (inputs.volume <= 0) {
    checks.push(outcome('volume', 'fail', 'Volume is 0; a quote needs a quantity'));
  } else if (inputs.purchaseLot > inputs.volume) {
    checks.push(
      outcome(
        'volume',
        'warn',
        `Purchase lot ${inputs.purchaseLot} is larger than the volume ${inputs.volume}`,
      ),
    );
  } else {
    checks.push(
      outcome(
        'volume',
        'pass',
        `Volume ${inputs.volume}, purchase lot ${inputs.purchaseLot}`,
      ),
    );
  }

  const highAttrition = data.bomLines.filter((line) => line.attritionPct > MAX_ATTRITION);
  checks.push(
    highAttrition.length > 0
      ? outcome(
          'attrition',
          'warn',
          `Above 10%: ${listOf(highAttrition.map((line) => `${lineLabel(line)} (${percent(line.attritionPct)})`))}`,
        )
      : outcome('attrition', 'pass', 'Every line is at 10% attrition or below'),
  );

  const zeroRates = RATE_CARD.filter(({ key }) => inputs[key] === 0);
  checks.push(
    zeroRates.length > 0
      ? outcome(
          'rateCard',
          'warn',
          `Zero rates: ${zeroRates.map(({ label }) => label).join(', ')}`,
        )
      : outcome('rateCard', 'pass', 'Every rate card entry is set'),
  );

  const { labourMinutes, testMinutes } = fresh.conversion;
  const minutes = `Labour ${labourMinutes.toFixed(2)} min, test ${testMinutes.toFixed(2)} min per unit`;
  checks.push(
    outcome(
      'conversion',
      labourMinutes === 0 || testMinutes === 0 ? 'warn' : 'pass',
      minutes,
    ),
  );

  const profit = inputs.profitPct;
  checks.push(
    outcome(
      'margin',
      profit < 0 ? 'fail' : profit < MIN_PROFIT ? 'warn' : 'pass',
      `Profit ${percent(profit)} of cost`,
    ),
  );

  const zeroNre = data.nreLines.filter((line) => line.amountUsd === 0);
  checks.push(
    zeroNre.length > 0
      ? outcome(
          'nre',
          'warn',
          `${plural(zeroNre.length, 'NRE line')} at 0: ${listOf(zeroNre.map((line) => line.item || line.id))}`,
        )
      : outcome(
          'nre',
          'pass',
          `${plural(data.nreLines.length, 'NRE line')}, ${usd(fresh.summary.nreTotalUsd)} in total`,
        ),
  );

  const openCount = data.openItems.length;
  checks.push(
    outcome(
      'openItems',
      openCount > 0 ? 'warn' : 'pass',
      openCount > 0
        ? `${plural(openCount, 'open item')} still to settle`
        : 'No open items',
    ),
  );

  const client = priceSheetForClient(data, fresh, 1);
  const clientUnitUsd = Number(client.unitPrice) / 100;
  const gap = Math.abs(clientUnitUsd - fresh.summary.unitPriceUsd);
  checks.push(
    !client.fits
      ? outcome('categoryTieOut', 'fail', 'The customer prices are too large to quote')
      : outcome(
          'categoryTieOut',
          gap > TIE_OUT_TOLERANCE_USD ? 'fail' : 'pass',
          `The eight category prices add up to ${usd(clientUnitUsd)} against a unit price of ${usd(fresh.summary.unitPriceUsd)} (${usd(gap)} apart)`,
        ),
  );

  return checks;
};

/** The checks that block an approval: every one at `fail`. */
export const failedCheckKeys = (
  checks: CostingAutoCheck[],
): BoxBuildCostingAutoCheckKey[] =>
  checks.filter((check) => check.status === 'fail').map((check) => check.key);
