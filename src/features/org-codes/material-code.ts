import { MATERIAL_CODE_PAD } from '../../shared/constants/constants.js';

/*
 * The material code's shape — `EL-Res-0000001`: the org's short code, the family, the number.
 * Pure string work, apart from the allocator, so callers can use it without reaching into a
 * repository.
 *
 * `withMaterialFamily`, which rewrote a code's family segment, used to live here. Nothing at
 * runtime called it: correcting a part's category deliberately does NOT move its code, because
 * the code is printed on purchase orders, labels and bin cards, and an identifier that rewrites
 * itself invalidates all three without saying so. Its last caller was `db:backfill-material-
 * catalogue`, a bulk correction somebody ran and watched — and that script has been deleted, so
 * the function went with it. `specs.category` is what a part is filed as now; the family segment
 * is what it was filed as when the code was issued.
 */

/** The printed shape of a material code. */
export const formatMaterialCode = (
  shortCode: string,
  family: string,
  value: number,
): string => `${shortCode}-${family}-${String(value).padStart(MATERIAL_CODE_PAD, '0')}`;
