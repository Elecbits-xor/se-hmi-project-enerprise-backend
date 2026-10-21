import type {
  ComponentCategory,
  ComponentCategorySource,
  MaterialItemType,
} from '../../shared/constants/constants.js';

/*
 * Distributor category text -> family, first match wins. Ordered so the specific beats the
 * general: "Schottky Diodes & Rectifiers" is a diode before anything else could claim it, and
 * the transistor and diode rules run before the broad IC one.
 *
 * Words are matched whole where a bare substring would misfire: "led" is inside "assembled",
 * "ic" inside "ceramic" and "optoelectronics".
 */
const RULES: ReadonlyArray<[ComponentCategory, RegExp]> = [
  ['Cap', /capacitor|\bmlcc\b/i],
  ['Res', /resistor|thermistor|potentiometer|rheostat/i],
  ['Ind', /inductor|choke|ferrite|\bcoils?\b/i],
  ['Dio', /diode|rectifier|zener|\btvs\b|\bleds?\b/i],
  ['Trn', /transistor|mosfet|\bigbt\b|\bbjt\b/i],
  ['Xtl', /crystal|oscillator|resonator/i],
  ['Con', /connector|interconnect|header|housing|terminal block|\bsockets?\b/i],
  [
    'IC',
    /integrated circuit|\bics?\b|amplifier|op amp|regulator|microcontroller|\bmcus?\b|memory|eeprom|shift register|\blogic\b|driver|\badcs?\b|\bdacs?\b/i,
  ],
];

/**
 * The family a distributor's category text points at, or null when no rule places it. The
 * caller decides what null means: `Oth` when a part has to be created regardless, a question to
 * the user when one can be asked.
 */
export const componentCategoryFromCatalogue = (
  text: string | null | undefined,
): ComponentCategory | null => {
  if (!text) return null;
  for (const [category, pattern] of RULES) if (pattern.test(text)) return category;
  return null;
};

/**
 * The category a component files under when nobody named one: the material category its
 * distributor category maps to, when that is an active COMPONENT category (a screw entered as a
 * component must not take `MEC`); else the family the catalogue text points at; else `Oth`.
 */
export const fileComponentUnder = (
  mapped: { code: string; itemType: MaterialItemType; status: string } | undefined,
  catalogueText: string | null | undefined,
): string => fileComponentWithSource(mapped, catalogueText).code;

/** The same answer, with which step gave it (see `ComponentCategorySource`). */
export const fileComponentWithSource = (
  mapped: { code: string; itemType: MaterialItemType; status: string } | undefined,
  catalogueText: string | null | undefined,
): { code: string; source: Exclude<ComponentCategorySource, 'manual'> } => {
  if (isFilable(mapped)) return { code: mapped.code, source: 'mapped' };
  const fromText = componentCategoryFromCatalogue(catalogueText);
  return fromText
    ? { code: fromText, source: 'keyword' }
    : { code: 'Oth', source: 'none' };
};

/**
 * Whether a category can take a component: an active COMPONENT category. Shared by the mapping
 * and an org's own choice, so a retired choice falls back to the automatic answer rather than
 * filing a new part somewhere it can no longer go.
 */
export const isFilable = <T extends { itemType: MaterialItemType; status: string }>(
  category: T | undefined,
): category is T =>
  category !== undefined &&
  category.itemType === 'component' &&
  category.status === 'active';
