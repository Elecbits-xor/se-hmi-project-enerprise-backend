import type { BomType } from '../../shared/constants/constants.js';

/*
 * The category a line of a mechanical or other-material BOM starts under. Such a line has no
 * catalogue part for the distributor mapping to file it by, so without this it would reach the
 * store as an unplaced component.
 *
 * The BOM's kind gives the default (a mechanical BOM is hardware, an "other" BOM is consumables),
 * and a few unmistakable words on the line move it to packing material or an enclosure. A person
 * can change it on the line; this is only where it starts. Electrical lines return null: their
 * category comes from the part.
 */
const RULES: ReadonlyArray<[code: string, pattern: RegExp]> = [
  [
    'PKG',
    /\b(cartons?|boxes|box|bags?|pouch(es)?|labels?|foam|bubble wrap|packing|packaging|pallets?|stretch film)\b/i,
  ],
  ['ENC', /\b(enclosures?|housings?|cabinets?|casing)\b/i],
];

const DEFAULT_BY_BOM_TYPE: Record<Exclude<BomType, 'electrical'>, string> = {
  mechanical: 'MEC',
  other: 'CSM',
};

export const defaultLineCategoryCode = (
  bomType: BomType,
  ...words: Array<string | null | undefined>
): string | null => {
  if (bomType === 'electrical') return null;
  const text = words.filter(Boolean).join(' ');
  for (const [code, pattern] of RULES) if (pattern.test(text)) return code;
  return DEFAULT_BY_BOM_TYPE[bomType];
};
