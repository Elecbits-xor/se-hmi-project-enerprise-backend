import type { ComponentCategory } from '../../shared/constants/constants.js';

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
