import type { MaterialItemType, ServiceType } from '../../shared/constants/constants.js';

/**
 * What an arriving delivery is, worked out from where it was ordered. Pure: the repository reads
 * the facts (`readArrivalFacts`) and creates the material; this only decides.
 *
 * Without it every arrival became a component, so a batch of bare boards from a fab order reached
 * the store as "component / Other" under the project's name, and a carton of screws the same.
 */

/** The facts about one receipt line, read in one query along its order chain. */
export type ArrivalFacts = {
  // What the receipt line says it is (inward_lines.material_kind).
  materialKind: string | null;
  // What kind of order line it was received against (order_items.service_type).
  serviceType: ServiceType | null;
  // The category on the sourcing BOM line it was ordered from: chosen by hand, or the default a
  // non-electrical BOM gave it.
  lineCategory: { code: string; itemType: MaterialItemType; status: string } | null;
  // The sourcing project's BOM kind, when the delivery belongs to one.
  bomType: string | null;
  // The fab project's board specification, when the delivery belongs to one.
  pcbSpecification: unknown;
};

export type ArrivalKind =
  // A component; `categoryCode` when the order already decided it, else the catalogue does.
  | { itemType: 'component'; categoryCode: string | null }
  | { itemType: Exclude<MaterialItemType, 'component'>; specs: Record<string, unknown> };

const isPositiveNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

/**
 * A bare board's inventory specs from the fab project it was ordered on. A PCB item must state
 * its layer count, so a project that somehow lacks one gives null and the arrival stays a
 * component rather than inventing a number.
 */
export const pcbSpecsFrom = (specification: unknown): Record<string, unknown> | null => {
  if (!specification || typeof specification !== 'object') return null;
  const spec = specification as Record<string, unknown>;
  if (!isPositiveNumber(spec.layers) || !Number.isInteger(spec.layers)) return null;
  return {
    layers: spec.layers,
    ...(isPositiveNumber(spec.length) ? { lengthMm: spec.length } : {}),
    ...(isPositiveNumber(spec.width) ? { widthMm: spec.width } : {}),
    ...(isPositiveNumber(spec.pcbThickness) ? { thicknessMm: spec.pcbThickness } : {}),
  };
};

/**
 * The item type (and, for a component, the category) an arrival is created as:
 * 1. a fab order, or a receipt line marked `pcb`: a **PCB**, specified from its fab project;
 * 2. an assembly or box-build order: an **assembly**;
 * 3. a sourcing BOM line with a category (chosen by hand, or its BOM's default): that category,
 *    and that category's item type (a mechanical line arrives as mechanical);
 * 4. a line of a mechanical or other-material BOM without one: mechanical or consumable;
 * 5. anything else: a **component**, filed from the catalogue as before.
 * A retired category, or a board with no layer count, falls through to the next rule.
 */
export const classifyArrival = (facts: ArrivalFacts): ArrivalKind => {
  if (facts.serviceType === 'pcb_fabrication' || facts.materialKind === 'pcb') {
    const specs = pcbSpecsFrom(facts.pcbSpecification);
    if (specs) return { itemType: 'pcb', specs };
  }
  if (facts.serviceType === 'pcb_assembly' || facts.serviceType === 'boxbuild') {
    return { itemType: 'assembly', specs: {} };
  }
  const chosen = facts.lineCategory;
  if (chosen && chosen.status === 'active') {
    if (chosen.itemType === 'component')
      return { itemType: 'component', categoryCode: chosen.code };
    // A PCB category on a sourcing line has no board specification to create it with.
    if (chosen.itemType !== 'pcb') return { itemType: chosen.itemType, specs: {} };
  }
  if (facts.bomType === 'mechanical') return { itemType: 'mechanical', specs: {} };
  if (facts.bomType === 'other') return { itemType: 'consumable', specs: {} };
  return { itemType: 'component', categoryCode: null };
};
