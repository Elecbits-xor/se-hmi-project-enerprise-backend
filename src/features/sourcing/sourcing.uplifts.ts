import { and, eq, inArray } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  components,
  globalMslLevels,
  globalUoms,
  hsnImportRules,
} from '../../db/schema/index.js';
import type { QuoteMslSnapshot } from '../../db/schema/msl.js';
import type { QuoteUomSnapshot } from '../../db/schema/uom.js';
import { percentToBps, priceOffer, type OfferUplifts } from './sourcing.pricing.js';

/**
 * What uplifts an offer is priced with, and what they make its price.
 *
 * Shared by BOTH write paths — the enrichment freeze (`sourcing.quote.repository.ts`)
 * and the vendor's own quote (`sourcing.vendor-quotes.repository.ts`) — and called
 * from inside each one's transaction, with the same `tx`.
 *
 * That placement is deliberate. Both paths resolve the offer's `component_id` inside their
 * transaction, and the duty rates are a fact ABOUT that component. Resolving the rates earlier,
 * in the service, would read the line's part before the transaction pinned it: a line re-sourced
 * in between would produce an offer carrying one part's id and another part's duty. Pricing
 * where the id is decided makes that impossible rather than unlikely.
 *
 * The rule itself stays pure — `priceOffer` in `sourcing.pricing.ts` — so what lives
 * here is the lookup and the defaults, not the arithmetic.
 *
 * WHOSE FIGURES WIN. A vendor entering their own price states their own uplifts, exactly as they
 * do on a fabrication, assembly or box build cost line — they are the seller and the margin is
 * theirs. What is resolved here are the DEFAULTS, and they exist for the offers nobody types:
 * the DigiKey and Mouser rows the enrichment worker fetches, which are Elecbits' own sourcing and
 * so take Elecbits' duty rates and Elecbits' margin.
 *
 * So the precedence is: platform defaults <- the part's tariff line <- whatever the seller typed.
 * An override of `undefined` is not an override; only a value the caller actually supplied
 * displaces the default beneath it.
 */

/**
 * The platform's markup on a landed cost, in basis points. Mirrors the column default so a row
 * written by a path that forgets to price still means the same thing as one that did.
 */
export const DEFAULT_MARGIN_BPS = 1500;

/**
 * Freight, insurance and inland default to ZERO, and that is a decision rather than a
 * placeholder: they are per-consignment logistics, not tariff facts. Nobody can state a true
 * per-unit freight for a BOM line at quoting time, and a guessed one would move a price that
 * someone is about to be billed. Zero means "not applied yet", which is honest and visible;
 * whoever knows the real figure enters it and the line reprices.
 */
const ZERO_LOGISTICS = { freight: '0', insurance: '0', inland: '0' } as const;

/**
 * The unit a component-sourcing line is priced in when nobody says otherwise.
 *
 * A BOM line is usually pieces — but only usually, which is why the offer stores a real unit
 * rather than assuming one: a BOM carries wire, sleeving and solder, measured in metres or
 * grams. A vendor states theirs; a fetched distributor line takes this.
 */
export const DEFAULT_UOM_CODE = 'uom-numbers';

/** The count unit's snapshot, for freezing onto a fetched line. Undefined only if the catalogue
 *  has not been seeded, which the caller treats as "no unit" rather than failing the quote. */
export const findCountUom = async (
  tx: DbClient,
): Promise<QuoteUomSnapshot | undefined> => {
  const rows = await tx.orm
    .select({
      id: globalUoms.id,
      code: globalUoms.code,
      name: globalUoms.name,
      symbol: globalUoms.symbol,
      category: globalUoms.category,
    })
    .from(globalUoms)
    .where(and(eq(globalUoms.code, DEFAULT_UOM_CODE), eq(globalUoms.status, 'active')))
    .limit(1);
  return rows[0];
};

/** What a fetched line inherits from the catalogue part itself, rather than from the tariff. */
export interface PartSupplyDefaults {
  /** The part's classified HSN code, used as the line's tax code. */
  taxCode: string | null;
  /** The catalogue's description of the part. */
  description: string | null;
  /**
   * The part's moisture sensitivity level, already resolved onto the component by enrichment from
   * the distributor's own wording. Frozen onto an automatic offer exactly as `uom` is: an offer
   * has to reproduce what was quoted even if the level row is corrected later.
   *
   * Null when the catalogue has no level — the distributor reported none, or its wording did not
   * normalise. That is "not stated", which is NOT the 'Not Applicable' level.
   */
  msl: QuoteMslSnapshot | null;
}

/**
 * Tax code and description per component.
 *
 * Separate from `findTariffDefaults` and deliberately NOT joined to `hsn_import_rules`: a part
 * whose code has no tariff row still has a description and still has a code worth recording, and
 * an inner join would drop both.
 */
export const findPartSupplyDefaults = async (
  tx: DbClient,
  componentIds: string[],
): Promise<Map<string, PartSupplyDefaults>> => {
  const ids = [...new Set(componentIds)];
  if (ids.length === 0) return new Map();

  // LEFT join: a part with no classified level still has a tax code and a description, and an
  // inner join would silently cost an offer both of those.
  const rows = await tx.orm
    .select({
      componentId: components.id,
      taxCode: components.hsnCode,
      description: components.description,
      mslId: globalMslLevels.id,
      mslCode: globalMslLevels.code,
      mslName: globalMslLevels.name,
    })
    .from(components)
    .leftJoin(globalMslLevels, eq(globalMslLevels.id, components.mslLevelId))
    .where(inArray(components.id, ids));

  return new Map(
    rows.map((r) => [
      r.componentId,
      {
        taxCode: r.taxCode,
        description: r.description,
        // Every field checked, though only the id can really be absent: the rest are NOT NULL on
        // `global_msl_levels` and read as nullable only because the join is a LEFT one. Checking
        // them is what keeps the snapshot's non-nullable shape without an assertion.
        msl:
          r.mslId && r.mslCode && r.mslName
            ? { id: r.mslId, code: r.mslCode, name: r.mslName }
            : null,
      },
    ]),
  );
};

/** The tariff facts an offer inherits from its component's classified HSN code. */
export interface TariffDefaults {
  basicCustomsDutyPct: string;
  swsPercent: string;
  /** IGST paid at customs. Never billed — see the columns in `quotes.ts`. */
  igstPercent: string;
  /** Output GST on the sale, in BPS — the same field the other three services carry on their
   *  offer header, here per line. This is the one the customer pays. */
  taxRateBps: number;
}

/**
 * Nothing known — no component, no classified code, or a code with no tariff row.
 *
 * Zero rates quote the line at cost plus margin, which is wrong-but-visible rather than
 * wrong-and-silent: the offer still carries the code it was priced against, and a code with no
 * rate is worth surfacing to whoever is quoting. Inventing a "typical" 10% would be a guess
 * presented as a tariff fact.
 */
const NO_TARIFF: TariffDefaults = {
  basicCustomsDutyPct: '0',
  swsPercent: '0',
  igstPercent: '0',
  taxRateBps: 0,
};

/**
 * The tariff line behind each of the given components, keyed by component id.
 *
 * `hsn_import_rules` is a global reference set with no `org_id` — the duty on a part is the same
 * fact for every tenant — so the join to it is deliberately unscoped. The components are not:
 * the caller passes ids it has already scoped, and an inner join means a component whose
 * `hsn_code` is null or unmatched simply has no entry, which `upliftsFor` reads as NO_TARIFF.
 */
export const findTariffDefaults = async (
  tx: DbClient,
  componentIds: string[],
): Promise<Map<string, TariffDefaults>> => {
  const ids = [...new Set(componentIds)];
  if (ids.length === 0) return new Map();

  const rows = await tx.orm
    .select({
      componentId: components.id,
      basicCustomsDutyPct: hsnImportRules.bcdPercent,
      swsPercent: hsnImportRules.swsPercent,
      igstPercent: hsnImportRules.igstPercent,
    })
    .from(components)
    .innerJoin(hsnImportRules, eq(components.hsnCode, hsnImportRules.hsnCode))
    .where(inArray(components.id, ids));

  return new Map(
    rows.map((r) => [
      r.componentId,
      {
        // A tariff row may carry a null rate where CBIC notifies none; that is a zero, not a
        // missing value, and it must not turn into the string "null" on the offer.
        basicCustomsDutyPct: r.basicCustomsDutyPct ?? '0',
        swsPercent: r.swsPercent ?? '0',
        igstPercent: r.igstPercent ?? '0',
        // The tariff publishes ONE rate per code, and the domestic GST rate on a good is the
        // same number as the IGST charged on importing it. So both default from the same column
        // — but into SEPARATE fields, so a line whose sale rate differs from its import rate can
        // say so without either being re-derived from the other.
        //
        // Converted to bps on the way in: the tariff publishes percent, every service bills in
        // bps, and converting once here beats converting at each of the three places that read it.
        taxRateBps: percentToBps(Number(r.igstPercent ?? '0')),
      },
    ]),
  );
};

/**
 * What a seller stated for themselves. Every field optional: a vendor pricing a 200-line BOM
 * types the two that matter to them and inherits the rest, which is the only way per-line uplifts
 * are usable at BOM scale (note 62 rejected prompting for all six, per line).
 *
 * `swsPercent` means POINTS OF ASSESSABLE VALUE, the same as the tariff column it displaces —
 * 0.75 against a 7.5% BCD. Component sourcing is the only service that carries a surcharge at
 * all; fabrication collects anti-dumping duty instead.
 */
export type UpliftOverrides = Partial<{
  freight: string;
  insurance: string;
  inland: string;
  basicCustomsDutyPct: string;
  swsPercent: string;
  igstPercent: string;
  taxRateBps: number;
  marginBps: number;
}>;

/** Strip the keys whose value is `undefined`, so spreading an override cannot blank a default. */
const stated = (overrides: UpliftOverrides): UpliftOverrides =>
  Object.fromEntries(Object.entries(overrides).filter(([, v]) => v !== undefined));

/**
 * The full uplift set for one offer: platform policy, then the part's tariff line, then whatever
 * the seller stated — each layer displacing the one before it.
 */
export const upliftsFor = (
  componentId: string | null | undefined,
  tariffs: Map<string, TariffDefaults>,
  overrides: UpliftOverrides = {},
): OfferUplifts & TariffDefaults => {
  const tariff = (componentId && tariffs.get(componentId)) || NO_TARIFF;
  return {
    ...ZERO_LOGISTICS,
    ...tariff,
    marginBps: DEFAULT_MARGIN_BPS,
    ...stated(overrides),
  };
};

/** The MCMA columns an offer row carries, derived from its price and its uplifts. */
export type McmaColumns = {
  freight: string;
  insurance: string;
  inland: string;
  basicCustomsDutyPct: string;
  swsPercent: string;
  igstPercent: string;
  marginBps: number;
  landedUnitCost: string | null;
  quotedUnitPrice: string | null;
};

/**
 * The MCMA block for one offer: the uplifts it is priced with, and what they make of its cost.
 *
 * A null `sourcedUnitCost` is the not-found / out-of-stock case: there is no cost to land or
 * quote, so both derived figures stay null and the margin is dropped to zero. A margin sitting on
 * a row with no price is a number waiting to be believed.
 */
/**
 * The MCMA block for an offer that is NOT marked up: what the supplier charges is what the
 * buyer is quoted.
 *
 * Used for a distributor quoting the platform vendor (note 40). That leg is a purchase, not a
 * sale — DigiKey charges what DigiKey charges, and there is nobody to add a margin for. The
 * markup happens once, on the leg where the platform vendor quotes ITS customer, and applying
 * it here as well would compound two margins into a price nobody set.
 *
 * Every uplift is zero rather than absent: the columns are NOT NULL, and a zero states "none
 * applied" where a default would quietly apply one.
 */
export const passThroughMcma = (
  sourcedUnitCost: string | null | undefined,
): McmaColumns => ({
  freight: '0',
  insurance: '0',
  inland: '0',
  basicCustomsDutyPct: '0',
  swsPercent: '0',
  igstPercent: '0',
  marginBps: 0,
  landedUnitCost: sourcedUnitCost ?? null,
  quotedUnitPrice: sourcedUnitCost ?? null,
});
export const mcmaFor = (
  sourcedUnitCost: string | null | undefined,
  componentId: string | null | undefined,
  tariffs: Map<string, TariffDefaults>,
  overrides: UpliftOverrides = {},
): McmaColumns => {
  const uplifts = upliftsFor(componentId, tariffs, overrides);
  if (sourcedUnitCost == null) {
    return { ...uplifts, marginBps: 0, landedUnitCost: null, quotedUnitPrice: null };
  }
  const priced = priceOffer(sourcedUnitCost, uplifts);
  return { ...uplifts, ...priced };
};
