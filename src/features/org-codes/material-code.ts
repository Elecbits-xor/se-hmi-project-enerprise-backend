import { MATERIAL_CODE_PAD } from '../../shared/constants/constants.js';

/*
 * The material code's shape — `EL-Res-0000001`: the org's short code, the family, the number.
 * Pure string work, apart from the allocator, so the inventory service and the renumbering script
 * can use it without reaching into a repository.
 */

/** The printed shape of a material code, shared by allocation and the family rewrite. */
export const formatMaterialCode = (
  shortCode: string,
  family: string,
  value: number,
): string => `${shortCode}-${family}-${String(value).padStart(MATERIAL_CODE_PAD, '0')}`;

/**
 * The same code under another family — `EL-Oth-0000012` -> `EL-Dio-0000012` — for a component
 * whose category is corrected. The org letters and the number never move. Null for a code not in
 * this shape (one issued before it), which the caller leaves alone.
 */
export const withMaterialFamily = (code: string, family: string): string | null => {
  // The family may hold digits: category codes are 2 to 4 letters OR digits.
  const match = /^([A-Z0-9]{2})-[A-Za-z0-9]+-(\d+)$/.exec(code);
  return match ? `${match[1]}-${family}-${match[2]}` : null;
};
