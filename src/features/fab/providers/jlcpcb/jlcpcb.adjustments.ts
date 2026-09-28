/**
 * What the mapper had to change about a board before JLCPCB would price it.
 *
 * JLCPCB does not offer every option this platform lets a customer configure. Before this
 * existed, two things happened and neither was visible: an option JLC could not express was
 * dropped SILENTLY (`addIfChosen` called `svc.add(key, label[value])`, and `add` returns early
 * on `undefined`), and one specific option — mark-on-PCB — threw, which cost the whole quote.
 * Seven attempts, zero JLC offers, and no record anywhere of which option was to blame.
 *
 * So the mapper now records every divergence instead. A quote still comes back, priced on what
 * JLC does support, and the list below says exactly what it is a price FOR. Elecbits reads it
 * before forwarding and decides whether the board it describes is the board the customer asked
 * for.
 */

/** One option JLCPCB could not take as configured. */
export type JlcpcbAdjustment = {
  /** The vendor-facing parameter, named as JLC names it. */
  param: string;
  /** A human label for the same thing, for a screen that should not read like a payload. */
  label: string;
  /** What the customer configured. */
  requested: string;
  /**
   * What was sent instead — JLCPCB's own default for that parameter. Null when the option was
   * simply left out of the request, which is not the same thing: an omitted option means JLC
   * priced without it, a substituted one means JLC priced a different choice.
   */
  applied: string | null;
  /**
   * `omitted`     — the customer chose something JLC cannot express, so it was left out.
   * `substituted` — the customer chose something JLC cannot express, so JLC's default was sent.
   * `defaulted`   — the customer chose NOTHING, and JLC requires a value, so its default was
   *                 sent. Distinct from the other two because nothing was overridden: there is
   *                 no `requested` choice to compare against. It still has to be recorded, since
   *                 a value nobody chose is still one the price depends on.
   */
  kind: 'omitted' | 'substituted' | 'defaulted';
};

/**
 * The options whose divergence REFUSES the quote instead of being substituted.
 *
 * Substituting freely is right for cosmetic and handling choices — a different box, a silkscreen
 * process, an inspection report. It is wrong for anything that changes the board's electrical or
 * material identity, because the price would then be for a stack-up we cannot build and nobody
 * reading "₹18,420" would know. A cheap price for the wrong board is worse than no price.
 *
 * Named in OUR vocabulary rather than JLC's, because the two kinds of parameter arrive here by
 * different routes: some are service configs (`materialType`), others are positional fields in
 * `pcbParam` (`copperWeight`, `surfaceFinish`). A reader should not have to know which is which
 * to understand why a board was refused.
 *
 * Not listed, and not substitutable either: layer count, dimensions and base material. Those are
 * positional and have no default to fall back to, so an unsupported value is already a hard
 * failure — from JLC if not from us.
 */
export const BLOCKING_PARAMS: ReadonlySet<string> = new Set([
  // The copper the board is actually built with.
  'outerCopperWeight',
  'innerCopperWeight',
  // What the pads are finished with — changes solderability and cost materially.
  'surfaceFinish',
  // Controlled impedance is the whole reason a customer specifies a stack-up.
  'impedanceControl',
  // The laminate itself.
  'materialType',
  'highFrequencyMaterialType',
  'substrateType',
  'copperType',
]);

/** Thrown when a blocking parameter has no JLCPCB equivalent. Carries the offending option so
 *  the recorded attempt names it rather than saying only that the parameters were bad. */
export class UnsupportedBoardOption extends Error {
  readonly param: string;
  readonly requested: string;

  constructor(param: string, requested: string) {
    super(`JLCPCB does not support ${param} "${requested}"`);
    this.name = 'UnsupportedBoardOption';
    this.param = param;
    this.requested = requested;
  }
}

/** Accumulates what had to change, in the order the mapper encountered it. */
export const adjustmentLog = () => {
  const items: JlcpcbAdjustment[] = [];
  return {
    record: (entry: JlcpcbAdjustment): void => {
      items.push(entry);
    },
    all: (): JlcpcbAdjustment[] => items,
  };
};

export type AdjustmentLog = ReturnType<typeof adjustmentLog>;
