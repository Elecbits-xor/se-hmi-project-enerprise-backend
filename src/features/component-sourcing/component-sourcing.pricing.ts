/**
 * Component sourcing MCMA — what turns a distributor's price into a quoted one.
 *
 * The same chain fabrication runs, with one difference that matters: the duty rates are READ
 * from the tariff table rather than typed, so the social welfare surcharge is expressed the way
 * the tariff expresses it — as percentage POINTS of the assessable value, not as a rate on the
 * duty. See `swsPercent` below.
 *
 * Money here is a 6dp decimal string, not 2dp. A BOM line is priced per unit, and a unit
 * genuinely costs ₹0.00868 — DigiKey and Mouser publish high-volume passives at five decimal
 * places. Rounding a passive to paise and multiplying by 40,000 boards is how a line ends up
 * hundreds of rupees out, and rounding it to 4dp moves a price already on record. The order
 * total is rounded once, at checkout.
 */

/** Decimal places of the per-unit money this module works in — matches numeric(14, 6). */
const DECIMALS = 6;
const SCALE = 1_000_000n;

/** Basis points in a whole percent. */
const BPS_PER_PERCENT = 100n;

/** "0.00868" -> 8_680n at 6dp. Accepts any decimal the numeric column can hold. */
const toScaled = (decimal: string): bigint => {
  const [whole, fraction = ''] = decimal.split('.');
  const frac = (fraction + '0'.repeat(DECIMALS)).slice(0, DECIMALS);
  const sign = whole.startsWith('-') ? -1n : 1n;
  const abs = whole.replace('-', '');
  return sign * (BigInt(abs || '0') * SCALE + BigInt(frac));
};

/** 8_680n -> "0.008680". */
const toDecimal = (scaled: bigint): string => {
  const sign = scaled < 0n ? '-' : '';
  const abs = scaled < 0n ? -scaled : scaled;
  return `${sign}${abs / SCALE}.${(abs % SCALE).toString().padStart(DECIMALS, '0')}`;
};

/** `value × pct / 100`, rounded half-up. Scale-independent: it divides the scaled bigint. */
const applyPercent = (value: bigint, pct: string): bigint => {
  // The rate carries 2dp, so scale by 100 and divide it back out.
  const rate = BigInt(Math.round(Number(pct) * 100));
  return (value * rate + 5_000n) / 10_000n;
};

/** `value × bps / 10000`, rounded half-up. */
const applyBps = (value: bigint, bps: number): bigint =>
  (value * BigInt(bps) + 5_000n) / 10_000n;

/** The uplifts one offer is priced with. Rates come from the tariff line; the money does not. */
export type OfferUplifts = {
  /** Per unit, in the offer's own currency. */
  freight: string;
  insurance: string;
  inland: string;
  /** A rate ON the assessable value. */
  basicCustomsDutyPct: string;
  /** POINTS of the assessable value — not a rate on the duty. See the schema. */
  swsPercent: string;
  /** Markup on the landed cost. */
  marginBps: number;
};

export type PricedOffer = {
  landedUnitCost: string;
  quotedUnitPrice: string;
};

/**
 * Price one offer: sourced -> landed -> quoted, per unit.
 *
 *     sourcedUnitCost + freight + insurance = the assessable (CIF) value
 *       + BCD    (basicCustomsDutyPct OF the assessable value)
 *       + SWS    (swsPercent POINTS of the assessable value)
 *       + inland
 *       = landedUnitCost
 *       + margin (marginBps)            = quotedUnitPrice
 *
 * Both duty components key off the SAME base — the assessable value — which is what makes the
 * points convention work: `sws = 0.75% × assessable` is exactly 10% of a 7.5% duty without
 * anyone having to know that, and still correct on the tariff lines where it is not 10%.
 *
 * Rounding happens once per derived figure, never on the way through.
 */
export const priceOffer = (
  sourcedUnitCost: string,
  uplifts: OfferUplifts,
): PricedOffer => {
  const assessable =
    toScaled(sourcedUnitCost) + toScaled(uplifts.freight) + toScaled(uplifts.insurance);

  const bcd = applyPercent(assessable, uplifts.basicCustomsDutyPct);
  const sws = applyPercent(assessable, uplifts.swsPercent);

  const landed = assessable + bcd + sws + toScaled(uplifts.inland);
  const quoted = landed + applyBps(landed, uplifts.marginBps);

  return { landedUnitCost: toDecimal(landed), quotedUnitPrice: toDecimal(quoted) };
};

/** Exported for the checkout contributor, which multiplies a quoted unit out by the order qty. */
export const multiplyUnit = (unitPrice: string, quantity: number): string =>
  toDecimal(toScaled(unitPrice) * BigInt(quantity));

/** Exported so a caller can state a rate in bps without restating the conversion. */
export const percentToBps = (percent: number): number =>
  Math.round(percent * Number(BPS_PER_PERCENT));
