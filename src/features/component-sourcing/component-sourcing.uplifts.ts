import { eq, inArray } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { components, hsnImportRules } from '../../db/schema/index.js';
import { priceOffer, type OfferUplifts } from './component-sourcing.pricing.js';

/**
 * What uplifts an offer is priced with, and what they make its price.
 *
 * Shared by BOTH write paths — the enrichment freeze (`component-sourcing.quote.repository.ts`)
 * and the vendor's own quote (`component-sourcing.vendor-quotes.repository.ts`) — and called
 * from inside each one's transaction, with the same `tx`.
 *
 * That placement is deliberate. Both paths resolve the offer's `component_id` inside their
 * transaction, and the duty rates are a fact ABOUT that component. Resolving the rates earlier,
 * in the service, would read the line's part before the transaction pinned it: a line re-sourced
 * in between would produce an offer carrying one part's id and another part's duty. Pricing
 * where the id is decided makes that impossible rather than unlikely.
 *
 * The rule itself stays pure — `priceOffer` in `component-sourcing.pricing.ts` — so what lives
 * here is the lookup and the defaults, not the arithmetic.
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

/** The tariff facts an offer inherits from its component's classified HSN code. */
export interface TariffDefaults {
  basicCustomsDutyPct: string;
  swsPercent: string;
  igstPercent: string;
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
      },
    ]),
  );
};

/** The full uplift set for one component: tariff facts from the table, the rest from policy. */
export const upliftsFor = (
  componentId: string | null | undefined,
  tariffs: Map<string, TariffDefaults>,
): OfferUplifts & TariffDefaults => {
  const tariff = (componentId && tariffs.get(componentId)) || NO_TARIFF;
  return { ...ZERO_LOGISTICS, ...tariff, marginBps: DEFAULT_MARGIN_BPS };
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
  landedUnitPrice: string | null;
  quotedUnitPrice: string | null;
};

/**
 * The MCMA block for one offer.
 *
 * A null `unitPrice` is the not-found / out-of-stock case: there is no price to land or quote,
 * so both derived figures stay null and the margin is dropped to zero. A margin sitting on a row
 * with no price is a number waiting to be believed.
 */
export const mcmaFor = (
  unitPrice: string | null | undefined,
  componentId: string | null | undefined,
  tariffs: Map<string, TariffDefaults>,
): McmaColumns => {
  const uplifts = upliftsFor(componentId, tariffs);
  if (unitPrice == null) {
    return { ...uplifts, marginBps: 0, landedUnitPrice: null, quotedUnitPrice: null };
  }
  const priced = priceOffer(unitPrice, uplifts);
  return { ...uplifts, ...priced };
};
