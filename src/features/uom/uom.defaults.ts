import createError from 'http-errors';
import type { QuoteUomSnapshot } from '../../db/schema/index.js';
import type { UomRepository } from './uom.repository.js';

/**
 * The unit a line is counted in when nothing else states one.
 *
 * Most things this platform bills are counted: boards, assembled products, built boxes, and the
 * great majority of BOM lines. Only "usually", which is why a line stores a real unit rather
 * than assuming one — a BOM carries wire, sleeving and solder, measured in metres or grams, and
 * a vendor pricing by hand states theirs.
 *
 * It lives HERE, next to the catalogue it names, because four checkout contributors and two
 * quote paths all needed it and each had grown its own copy of the same string. Four places
 * holding one fact is four places to drift, and the drift would be silent: a line frozen with
 * the wrong unit still bills the right money and only reads wrong at the goods-in gate.
 */
export const DEFAULT_UOM_CODE = 'uom-numbers';

/**
 * The default unit's snapshot, or a 500.
 *
 * Throwing is the right answer at CHECKOUT: the catalogue is seeded, so a missing row is a
 * broken deployment rather than a bad order, and billing a line whose unit is unknown would
 * put the ambiguity on the invoice and in the receipt instead of in the logs. Quote-time
 * callers that would rather carry on without a unit read the repository directly.
 */
export const resolveDefaultUom = async (
  repo: UomRepository,
): Promise<QuoteUomSnapshot> => {
  const uom = await repo.findActiveSnapshotByCode(DEFAULT_UOM_CODE);
  if (!uom) {
    throw createError(500, 'The default unit of measure is missing from the catalogue', {
      code: 'DEFAULT_UOM_MISSING',
    });
  }
  return uom;
};
