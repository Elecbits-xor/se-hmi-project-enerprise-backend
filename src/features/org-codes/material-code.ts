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
 * The same code under another family — `EL-Oth-0000012` -> `EL-Dio-0000012`. The org letters and
 * the number never move. Null for a code not in this shape (one issued before it), which the
 * caller leaves alone.
 *
 * **No runtime path calls this any more, and re-wiring one would be a regression.** Correcting a
 * part's category used to move its code; it does not, because the code is printed on purchase
 * orders, labels and bin cards, and an identifier that rewrites itself invalidates all three
 * without saying so (see `inventory.service.ts`). `specs.category` is what a part is filed as
 * now; the family segment is what it was filed as when the code was issued.
 *
 * It survives for `db:backfill-material-catalogue` — a deliberate bulk correction somebody runs
 * and watches, which is a different act from an edit on the part page.
 */
export const withMaterialFamily = (code: string, family: string): string | null => {
  // The family may hold digits: category codes are 2 to 4 letters OR digits.
  const match = /^([A-Z0-9]{2})-[A-Za-z0-9]+-(\d+)$/.exec(code);
  return match ? `${match[1]}-${family}-${match[2]}` : null;
};
