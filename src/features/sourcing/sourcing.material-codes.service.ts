import createError from 'http-errors';
import type { Logger } from 'pino';
import type { DbClient } from '../../db/client.js';
import type { BomType, MaterialItemType } from '../../shared/constants/constants.js';
import {
  createDistributorCategoriesRepository,
  mappedMaterialCategory,
} from '../distributor-categories/distributor-categories.repository.js';
import { fileComponentUnder } from '../inventory/component-category.js';
import type {
  MaterialCodeRepository,
  MintableLine,
} from './sourcing.material-codes.repository.js';
import type { GenerateMaterialCodesResult } from './sourcing.types.js';

/**
 * Minting the org's own part codes (IPNs) for a project's BOM lines — the "generate codes"
 * action on the quotes screen. Factory function + DI, no classes.
 *
 * ── Why a button and not a side effect ──
 *
 * A material row means "this org recognises this part". That is a decision, and it belongs
 * where the person is already making decisions about these lines — the same screen that assigns
 * a line's category — rather than falling out of raising a purchase order. The alternative,
 * minting at PO time, fills the part master with parts from orders that were never placed.
 *
 * ── What it will not do ──
 *
 * A line with no MPN is SKIPPED, not minted. Identity here is the manufacturer part number: it
 * is what `uq_materials_org_spec_mpn` is built on and therefore the only thing that makes a
 * second click a no-op rather than a duplicate. Name-only lines — every line of an `other` BOM
 * today — need a key of their own before they can be minted safely, and inventing one per line
 * would mint a fresh code for the same screw on every click.
 *
 * ── What shelf a line files under ──
 *
 * `EL-Res-0000001` carries the shelf in the middle, so minting one means deciding it.
 *
 * The PROJECT's `bomType` decides the item type, and a category chosen on the line overrides it.
 * That order matters, and the reverse was wrong: deriving the item type from the category alone
 * means a line without one defaults to `component`, so a screw on a mechanical BOM mints as a
 * component filed under `Oth` — right number, wrong shelf, and wrong for everything downstream
 * that reads material kind. Only 10 of 36 mechanical lines in this database carry a category,
 * so that default would have been the normal case rather than the edge one.
 *
 *   electrical  -> component, and the family is its material category (below)
 *   mechanical  -> mechanical, family MEC
 *   other       -> UNKNOWN. A screw, a carton and an enclosure all live here and they do not
 *                  share a shelf, so the line is reported as needing a category rather than
 *                  guessed at. This is the only case that refuses.
 *
 * A component always has a shelf even when nobody chose one: the distributor category's mapping,
 * then the catalogue's category text, then `Oth` for somebody to correct. That is
 * `fileComponentUnder`, the same ladder a part walks arriving at goods-in — so a part minted here
 * and the same part received later land in the same place.
 */
export const createMaterialCodeService = (deps: {
  db: DbClient;
  repo: MaterialCodeRepository;
  log?: Logger;
}) => {
  const { db, repo, log } = deps;

  /** The item type a BOM of this kind holds when the line itself does not say. */
  const defaultItemTypeFor = (bomType: BomType): MaterialItemType | null => {
    if (bomType === 'electrical') return 'component';
    if (bomType === 'mechanical') return 'mechanical';
    // 'other' holds consumables, packing and enclosures alike — no default is honest.
    return null;
  };

  /** What a line will be filed as, or why it cannot be. */
  const resolveFiling = async (
    line: MintableLine,
    bomType: BomType,
  ): Promise<
    | { ok: true; itemType: MaterialItemType; family: string | undefined }
    | { ok: false; reason: 'needs_category' }
  > => {
    // The line's own category wins; the BOM's kind is what answers when it has none.
    const itemType = line.chosenCategoryItemType ?? defaultItemTypeFor(bomType);
    if (!itemType) return { ok: false, reason: 'needs_category' };

    if (itemType !== 'component') {
      // The family is the item type itself; `allocateInternalPartNumber` reads it from there.
      return { ok: true, itemType, family: undefined };
    }

    if (line.chosenCategoryCode) {
      return { ok: true, itemType, family: line.chosenCategoryCode };
    }

    /*
     * Nobody chose one, so file it the way goods-in would: the distributor category's mapping
     * first, then the catalogue's category text, then `Oth`. Never fails — a component always
     * has a shelf, even if it is the one marked "correct me".
     */
    const mapped = line.distributorCategoryId
      ? await mappedMaterialCategory(
          createDistributorCategoriesRepository(db),
          line.distributorCategoryId,
        )
      : undefined;
    return {
      ok: true,
      itemType,
      family: fileComponentUnder(mapped, line.catalogueCategory),
    };
  };

  /**
   * Mint a code for every line of the project that has an MPN and no part yet.
   *
   * Idempotent twice over: a line whose MPN already resolves to a material is skipped before
   * anything is written, and the insert itself defers to `uq_materials_org_spec_mpn` if another
   * request got there first.
   */
  const generateForProject = async (
    orgId: string,
    projectId: string,
    membershipId: string,
  ): Promise<GenerateMaterialCodesResult> => {
    const project = await repo.findProject(orgId, projectId);
    if (!project) {
      throw createError(404, 'Project not found', { code: 'PROJECT_NOT_FOUND' });
    }

    const baseUomId = await repo.findPiecesUomId();
    if (!baseUomId) {
      throw createError(500, 'The unit master is missing "Pieces"', {
        code: 'UOM_PIECES_MISSING',
      });
    }

    const lines = await repo.listLines(orgId, projectId);
    const result: GenerateMaterialCodesResult = {
      projectId,
      total: lines.length,
      minted: [],
      alreadyHadCode: 0,
      skippedNoMpn: [],
      needsCategory: [],
    };

    for (const line of lines) {
      if (line.existingMaterialCode) {
        result.alreadyHadCode += 1;
        continue;
      }

      const mpn = line.rawMpn?.trim();
      if (!mpn) {
        result.skippedNoMpn.push({ lineId: line.lineId, position: line.position });
        continue;
      }

      const filing = await resolveFiling(line, project.bomType);
      if (!filing.ok) {
        result.needsCategory.push({ lineId: line.lineId, position: line.position });
        continue;
      }

      const materialCode = await repo.mint({
        orgId,
        itemType: filing.itemType,
        family: filing.family,
        mpn,
        // Identity is the code plus a nameable row — the MPN is the best name we have before
        // anyone edits the part, and it is what the IQC auto-create falls back to as well.
        name: line.itemName?.trim() || mpn,
        manufacturer: line.manufacturerHint,
        componentId: line.componentId,
        baseUomId,
        membershipId,
      });

      if (materialCode) {
        result.minted.push({
          lineId: line.lineId,
          position: line.position,
          materialCode,
        });
      } else {
        // Lost the race to a concurrent click; the part exists, which is the outcome wanted.
        result.alreadyHadCode += 1;
      }
    }

    log?.info(
      {
        orgId,
        projectId,
        membershipId,
        minted: result.minted.length,
        alreadyHadCode: result.alreadyHadCode,
        skippedNoMpn: result.skippedNoMpn.length,
        needsCategory: result.needsCategory.length,
      },
      'material codes generated for project',
    );
    return result;
  };

  return { generateForProject };
};

export type MaterialCodeService = ReturnType<typeof createMaterialCodeService>;
