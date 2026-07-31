/**
 * Distributor shorthand -> tariff wording, for the lexical half of HSN search.
 *
 * BOM lines are written in DigiKey/Mouser shorthand while the tariff is written
 * in full words, so the two share no token at all:
 *
 *     query   CAP ALUM 1000UF 20% 25V RADIAL
 *     tariff  Electrical capacitors ... > aluminium electrolytic
 *
 * Measured on the 17-query lexical benchmark, that one gap is the sole remaining
 * miss: unexpanded, "CAP ALUM 1000UF 25V RADIAL" ranks a milling machine top,
 * because no lexical ranker can match words that aren't there.
 *
 * Expansions are ADDITIVE — the original text leads and expansions are appended.
 * A misread abbreviation then costs nothing, whereas substitution would destroy
 * signal whenever the guess is wrong ("MF" is metal film on a resistor and
 * microfarad nowhere; "TH" is through-hole, not thorium). Anything genuinely
 * ambiguous is left out entirely.
 *
 * This feeds the LEXICAL side only. The embedding already handles "ALUM" ->
 * "aluminium electrolytic", and padding its input dilutes the vector.
 */

/** Multi-word forms first: "CAP ALUM" is more specific than either token alone. */
const PHRASES: [RegExp, string][] = [
  [/\bcap\s+alum\b/, 'aluminium electrolytic capacitor'],
  [/\bcap\s+cer\b/, 'ceramic capacitor multilayer'],
  [/\bcap\s+tant\b/, 'tantalum capacitor'],
  [/\bcap\s+film\b/, 'film capacitor plastic dielectric'],
  [/\bcap\s+poly\b/, 'polymer aluminium electrolytic capacitor'],
  [/\bcap\s+mica\b/, 'mica capacitor'],
  [/\bfixed\s+ind\b/, 'fixed inductor coil'],
  [/\bres\s+smd\b/, 'surface mount chip resistor'],
  [/\bres\s+ttf\b/, 'thin film resistor'],
  [/\bthick\s+film\b/, 'thick film resistor'],
  [/\bthin\s+film\b/, 'thin film resistor'],
  [/\bmetal\s+film\b/, 'metal film resistor'],
  [/\bcarbon\s+film\b/, 'carbon film resistor'],
  [/\bferrite\s+bead\b/, 'ferrite bead inductor chip'],
  [/\bterm\s+block\b/, 'terminal block'],
  [/\bconn\s+hdr\b/, 'connector header plug socket'],
];

/**
 * Single tokens. Deliberately absent because they are ambiguous or too short to
 * be safe: A (amp/ampere/class), V (volt), W (watt), C (celsius/capacitance),
 * P (pin/pico), N (nano/negative), MF (metal film vs microfarad).
 */
const TOKENS = new Map<string, string>([
  // component families
  ['cap', 'capacitor'],
  ['res', 'resistor'],
  ['ind', 'inductor'],
  ['xtal', 'crystal quartz'],
  ['osc', 'oscillator'],
  ['conn', 'connector plug socket'],
  ['hdr', 'header connector'],
  ['recpt', 'receptacle connector'],
  ['xcvr', 'transceiver'],
  ['xstr', 'transistor'],
  ['fet', 'transistor field effect'],
  ['mosfet', 'transistor field effect'],
  ['igbt', 'transistor insulated gate'],
  ['scr', 'thyristor'],
  ['triac', 'thyristor'],
  ['rect', 'rectifier diode'],
  ['tvs', 'transient voltage suppressor diode'],
  ['zener', 'zener diode'],
  ['led', 'light emitting diode'],
  ['mov', 'varistor'],
  ['ntc', 'thermistor'],
  ['ptc', 'thermistor resettable fuse'],
  ['pot', 'potentiometer'],
  ['trimpot', 'trimmer potentiometer'],
  ['rly', 'relay'],
  ['ssr', 'solid state relay'],
  ['sw', 'switch'],
  ['xfmr', 'transformer'],
  ['trafo', 'transformer'],
  ['chk', 'choke inductor'],
  ['bead', 'ferrite bead inductor'],
  ['amp', 'amplifier'],
  ['opamp', 'operational amplifier'],
  ['reg', 'regulator'],
  ['ldo', 'low dropout linear regulator'],
  ['mcu', 'microcontroller'],
  ['mpu', 'microprocessor'],
  ['fpga', 'programmable logic'],
  ['cpld', 'programmable logic'],
  ['eeprom', 'memory'],
  ['sram', 'memory'],
  ['dram', 'memory'],
  ['flash', 'memory'],
  ['adc', 'analog to digital converter'],
  ['dac', 'digital to analog converter'],
  ['sens', 'sensor'],
  ['temp', 'temperature'],
  ['batt', 'battery'],
  ['bzr', 'buzzer sound signalling'],
  ['spkr', 'loudspeaker'],
  ['mic', 'microphone'],
  ['ant', 'antenna'],
  ['cb', 'circuit breaker'],

  // dielectric / material / construction
  ['cer', 'ceramic'],
  ['alum', 'aluminium electrolytic'],
  ['elec', 'electrolytic'],
  ['elect', 'electrolytic'],
  ['tant', 'tantalum'],
  ['poly', 'polymer'],
  ['mlcc', 'multilayer ceramic'],
  ['ww', 'wirewound'],
  ['smd', 'surface mount'],
  ['smt', 'surface mount'],
  ['th', 'through hole'],
  ['rad', 'radial leaded'],
  ['radial', 'radial leaded'],
  ['axial', 'axial leaded'],
  ['chip', 'chip surface mount'],
  ['pwr', 'power'],
  ['hv', 'high voltage'],
  ['lv', 'low voltage'],

  // packaging / form
  ['pos', 'position way'],
  ['ckt', 'circuit'],
  ['pcb', 'printed circuit board'],
  ['fpc', 'flexible printed circuit connector'],
  ['ffc', 'flat flexible cable connector'],
]);

/**
 * Unit symbols Postgres would otherwise lex as distinct tokens from their ASCII
 * spellings. Replaced BEFORE lowercasing: `'Ω'.toLowerCase()` is
 * `'ω'`, so a lowercase-first pass would leave every ohm sign unmatched.
 */
const SYMBOLS: [RegExp, string][] = [
  [/[µμ]F/gi, ' uf microfarad '],
  [/[µμ]H/gi, ' uh microhenry '],
  [/[ΩΩω]/g, ' ohm '],
  [/±/g, ' tolerance '],
  [/°/g, ' degree '],
];

const TOKEN_RE = /[a-z0-9]+/g;

/**
 * Return the query with shorthand expansions appended. The original text always
 * leads, so nothing is lost and a wrong expansion only adds a term rather than
 * replacing a good one.
 */
export const expandShorthand = (text: string): string => {
  if (!text.trim()) return text;

  let normalized = text;
  for (const [symbol, replacement] of SYMBOLS) {
    normalized = normalized.replace(symbol, replacement);
  }
  normalized = normalized.toLowerCase();

  const extra: string[] = [];
  for (const [pattern, expansion] of PHRASES) {
    if (pattern.test(normalized)) extra.push(expansion);
  }
  for (const token of normalized.match(TOKEN_RE) ?? []) {
    const expansion = TOKENS.get(token);
    if (expansion) extra.push(expansion);
  }
  if (extra.length === 0) return normalized;

  // De-duplicate, and drop words the query already contains — repeating a term
  // inflates its frequency, which is exactly what the lexical ranker scores on.
  const seen = new Set(normalized.match(TOKEN_RE) ?? []);
  const added: string[] = [];
  for (const word of extra.join(' ').split(' ')) {
    if (word && !seen.has(word)) {
      seen.add(word);
      added.push(word);
    }
  }

  return added.length > 0 ? `${normalized} ${added.join(' ')}` : normalized;
};
