import createError from 'http-errors';
import type { Logger } from 'pino';
import type { BomType, MaterialItemType } from '../../shared/constants/constants.js';
import type {
  DistributorCategoriesService,
  FiledCategory,
} from '../distributor-categories/distributor-categories.service.js';
import { materialCategoryCodeOf } from '../material-categories/material-category-of.js';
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
  repo: MaterialCodeRepository;
  // The whole BOM's automatic categories in one pass — see `resolveFiling`.
  distributorCategories: Pick<DistributorCategoriesService, 'fileUnderMany'>;
  log?: Logger;
}) => {
  const { repo, distributorCategories, log } = deps;

  /** The item type a BOM of this kind holds when the line itself does not say. */
  const defaultItemTypeFor = (bomType: BomType): MaterialItemType | null => {
    if (bomType === 'electrical') return 'component';
    if (bomType === 'mechanical') return 'mechanical';
    // 'other' holds consumables, packing and enclosures alike — no default is honest.
    return null;
  };

  /**
   * What a line will be filed as, or why it cannot be.
   *
   * Pure, and `filedByComponent` is why: the automatic answer used to be fetched here, one
   * distributor-category walk per line, which on a 105-line BOM was 105 round trips before a
   * single part was written. The whole BOM's worth is resolved once by the caller and handed in.
   */
  const resolveFiling = (
    line: MintableLine,
    bomType: BomType,
    filedByComponent: Map<string, FiledCategory>,
  ):
    | { ok: true; itemType: MaterialItemType; family: string | undefined }
    | { ok: false; reason: 'needs_category' } => {
    /*
     * The org's OWN part first, when the line already resolves to one.
     *
     * Unreachable on the normal path — a line with a part is skipped before it gets here — and
     * deliberately not left out for that reason. The lookup matches on the MPN *or* the
     * catalogue link, so a part found by one of those can perfectly well be filed under a shelf
     * neither the line nor the catalogue would have chosen; deriving a fresh answer there would
     * mint a code disagreeing with the part it belongs to. The precedence is the same one the
     * quotations read and `setLineCategory` both enforce: once a part is in the master, the
     * master decides.
     */
    if (line.existingMaterialItemType !== null) {
      const itemType = line.existingMaterialItemType;
      return {
        ok: true,
        itemType,
        family:
          itemType === 'component'
            ? materialCategoryCodeOf(itemType, line.existingMaterialSpecs)
            : undefined,
      };
    }

    // The line's own category wins next; the BOM's kind is what answers when it has none.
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
     * first, then the catalogue's category text, then `Oth`. `fileUnderMany` walked both rungs
     * for every component in one pass, so this is a lookup.
     *
     * A line with no catalogue part has no entry and falls to `Oth` — the same answer
     * `fileComponentUnder(undefined, null)` gives, reached without asking.
     */
    const filed = line.componentId ? filedByComponent.get(line.componentId) : undefined;
    return { ok: true, itemType, family: filed?.code ?? 'Oth' };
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

    /*
     * Every component's automatic category, in ONE pass, before any decision is made.
     *
     * `fileUnderMany` walks the distributor tree for the whole set and resolves the names with
     * it. Asking per line was the difference between three round trips and a hundred and five.
     * Distinct by component id, since a BOM repeats parts.
     */
    const componentsToFile = [
      ...new Map(
        lines
          .filter((line) => line.componentId !== null)
          .map((line) => [
            line.componentId as string,
            {
              id: line.componentId as string,
              distributorCategoryId: line.distributorCategoryId,
              category: line.catalogueCategory,
            },
          ]),
      ).values(),
    ];
    const filedByComponent = await distributorCategories.fileUnderMany(componentsToFile);

    /*
     * Decide every line first, write once. Nothing here touches the database, so a line that
     * cannot be minted costs nothing, and the parts that can are handed over as one batch.
     */
    const pending: {
      line: MintableLine;
      mpn: string;
      part: Parameters<MaterialCodeRepository['mintMany']>[0]['parts'][number];
    }[] = [];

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

      const filing = resolveFiling(line, project.bomType, filedByComponent);
      if (!filing.ok) {
        result.needsCategory.push({ lineId: line.lineId, position: line.position });
        continue;
      }

      pending.push({
        line,
        mpn,
        part: {
          itemType: filing.itemType,
          family: filing.family,
          mpn,
          // Identity is the code plus a nameable row — the MPN is the best name we have before
          // anyone edits the part, and it is what the IQC auto-create falls back to as well.
          name: line.itemName?.trim() || mpn,
          manufacturer: line.manufacturerHint,
          componentId: line.componentId,
        },
      });
    }

    /*
     * One transaction for the lot. Two lines of a BOM can name the same MPN, and only the first
     * can be inserted — the second is a conflict, gets no code back, and is counted as already
     * held, which is what it is.
     */
    const mintedByMpn = await repo.mintMany({
      orgId,
      baseUomId,
      membershipId,
      parts: pending.map((entry) => entry.part),
    });

    for (const { line, mpn } of pending) {
      const materialCode = mintedByMpn.get(mpn.toLowerCase());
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
