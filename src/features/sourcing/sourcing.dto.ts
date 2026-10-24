import type {
  QuoteComponentRow,
  QuoteLineRow,
  QuoteOfferRow,
} from './sourcing.quotation.repository.js';
import { materialCategoryCodeOf } from '../material-categories/material-category-of.js';
import type { ProjectCustomer } from '../projects/project-parties.schema.js';
import type { ProjectBomFile, ProjectRow } from './sourcing.repository.js';
import type { MaterialCategoryRow } from '../../db/schema/index.js';
import type { Project, Quotations, SetLineCategoryResult } from './sourcing.types.js';
import type { QuoteMslSnapshot } from '../../db/schema/msl.js';
import type { QuoteUomSnapshot } from '../../db/schema/uom.js';
import type { QuotePackagingSnapshot } from '../../db/schema/packaging.js';

/**
 * Row -> response DTO mappers for component sourcing. Pure functions, no I/O — the
 * one place a sourcing_projects row becomes the API `Project` shape, so services stay
 * about rules and serialization can't drift (the return type is the Zod-inferred
 * DTO, so a schema change breaks compilation here until the mapper is updated).
 *
 * The jsonb columns come back as `unknown` from the driver; they were validated by
 * Zod on write, so we assert them back to the documented shape.
 */
/*
 * The unit and packaging a line was REQUESTED in, rebuilt from the flat joined columns.
 *
 * Shaped as the same snapshot an offer carries, so a client compares like with like: the
 * question and the answer have one shape. The id is what decides presence — a left join that
 * matched nothing yields an object of nulls, not null.
 */
/**
 * The catalogue's moisture level for a quotable line — the PREFILL HINT the vendor form defaults
 * to, not an answer and not the customer's ask.
 *
 * Mirrors `requestedUomOf`: every field is checked, though only the id can really be absent. The
 * rest are NOT NULL on `global_msl_levels` and read as nullable only because the join is a LEFT
 * one, so checking them keeps the snapshot's non-nullable shape without an assertion.
 */
export const catalogueMslOf = (row: {
  catalogueMslId: string | null;
  catalogueMslCode: string | null;
  catalogueMslName: string | null;
}): QuoteMslSnapshot | null =>
  row.catalogueMslId && row.catalogueMslCode && row.catalogueMslName
    ? { id: row.catalogueMslId, code: row.catalogueMslCode, name: row.catalogueMslName }
    : null;

export const requestedUomOf = (row: {
  uomId: string | null;
  uomCode: string | null;
  uomName: string | null;
  uomSymbol: string | null;
  uomCategory: QuoteUomSnapshot['category'] | null;
}): QuoteUomSnapshot | null =>
  // Every field is checked, though only `uomId` can really be absent: the others are NOT NULL on
  // `global_uoms` and read as nullable here only because the join is a LEFT one. Checking them is
  // what lets the snapshot keep its non-nullable shape without an assertion.
  row.uomId && row.uomCode && row.uomName && row.uomSymbol && row.uomCategory
    ? {
        id: row.uomId,
        code: row.uomCode,
        name: row.uomName,
        symbol: row.uomSymbol,
        category: row.uomCategory,
      }
    : null;

export const requestedPackagingOf = (row: {
  packagingId: string | null;
  packagingCode: string | null;
  packagingName: string | null;
}): QuotePackagingSnapshot | null =>
  row.packagingId && row.packagingCode && row.packagingName
    ? { id: row.packagingId, code: row.packagingCode, name: row.packagingName }
    : null;

export const toProject = (
  row: ProjectRow,
  bomFiles: ProjectBomFile[],
  customer: ProjectCustomer,
): Project => ({
  id: row.id,
  customer,
  name: row.name,
  bomType: row.bomType,
  boardsCount: row.boardsCount,
  description: row.description,
  preferredPaymentTerms: row.preferredPaymentTerms as Project['preferredPaymentTerms'],
  certification: row.certification as Project['certification'],
  production: row.production as Project['production'],
  alternate: row.alternate as Project['alternate'],
  bomFiles,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

// --- Quotations ------------------------------------------------------------

type QuotationLine = Quotations['lines'][number];
type QuotationOffer = QuotationLine['offers'][number];
type QuotationComponent = NonNullable<QuotationLine['component']>;

/** Count the lines by status — derived in-memory so progress and the returned
 *  lines are always from the same snapshot (no separate, racy count query). */
const toProgress = (lines: QuoteLineRow[]): Quotations['progress'] => {
  const progress: Quotations['progress'] = {
    pending: 0,
    fetching: 0,
    sourced: 0,
    no_source: 0,
    failed: 0,
    awaiting_quote: 0,
    total: lines.length,
  };
  for (const line of lines) progress[line.status] += 1;
  return progress;
};

// Shared with the vendor's quoting lines, so the part reads the same on both sides — which is
// why it stays exported where main had made it local.
export const toComponent = (
  row: QuoteComponentRow,
  materialCategory: QuotationComponent['materialCategory'],
): QuotationComponent => ({
  id: row.id,
  mpn: row.mpn,
  manufacturer: row.manufacturer,
  primarySource: row.primarySource,
  description: row.description,
  detailedDescription: row.detailedDescription,
  category: row.category,
  materialCategory,
  datasheetUrl: row.datasheetUrl,
  imageUrl: row.imageUrl,
  productUrl: row.productUrl,
  lifecycleStatus: row.lifecycleStatus,
  rohsStatus: row.rohsStatus,
  eccn: row.eccn,
  htsusCode: row.htsusCode,
});

/**
 * One offer as the CUSTOMER sees it — an allowlist, field by field.
 *
 * The row it maps from no longer carries `sourced_unit_cost`, `source` or `price_breaks` either (the
 * repository stopped selecting them), so the buy price is two layers away from this response
 * rather than one `.omit()` away. See the note on `quoteOfferSchema`.
 */
const toOffer = (row: QuoteOfferRow): QuotationOffer => ({
  id: row.offerId,
  quotedByOrg: { id: row.quotedByOrgId, name: row.quotedByOrgName },
  reason: row.reason,
  currency: row.currency,
  // numeric comes back as a string from the driver.
  quotedUnitPrice: row.quotedUnitPrice != null ? Number(row.quotedUnitPrice) : null,
  quantity: row.quantity,
  adjustedQty: row.adjustedQty,
  stock: row.stock,
  moq: row.moq,
  // The catalogue snapshot, the same shape the other three services publish. The supplier's
  // own wording rides beside it: the snapshot says which form this is, the supplier string says
  // which orderable variation the price was frozen against.
  uom: row.uom,
  packaging: row.packaging,
  supplierPackaging: row.supplierPackaging,
  taxCode: row.taxCode,
  description: row.description,
  leadTimeDays: row.leadTimeDays,
  flags: row.flags,
  isSelected: row.offerId === row.selectedOfferId,
});

/** Assemble the per-BOM-file quotations response: progress + every line. */
export const toQuotations = (
  lines: QuoteLineRow[],
  offers: QuoteOfferRow[],
  componentRows: QuoteComponentRow[],
  // What each component files under, by component id (see the service).
  materialCategories: Map<string, QuotationComponent['materialCategory']>,
  // The words for the codes the org's OWN parts are filed under, by code. The master stores a
  // code and not a name, so a line filed by it needs this to read as anything but the code.
  categoryNamesByCode: Map<string, string>,
): Quotations => {
  const offersByLine = new Map<string, QuoteOfferRow[]>();
  for (const offer of offers) {
    const list = offersByLine.get(offer.bomLineItemId) ?? [];
    list.push(offer);
    offersByLine.set(offer.bomLineItemId, list);
  }
  const componentsById = new Map(componentRows.map((c) => [c.id, c]));

  return {
    progress: toProgress(lines),
    lines: lines.map((line) => {
      const lineOffers = offersByLine.get(line.id) ?? [];
      // Component from the line, else from the offer rows — a no_source line has a
      // null component_id on the line, but its frozen offers still carry the id.
      const componentId = line.componentId ?? lineOffers[0]?.componentId ?? null;
      const componentRow = componentId ? componentsById.get(componentId) : undefined;
      /*
       * What this line files under, best answer first.
       *
       * 1. THE ORG'S OWN PART, when the line resolves to one. Above even a choice made on the
       *    line, which reads backwards and is not: `setLineCategory` already refuses to let a
       *    project override a part that is in the master (409 COMPONENT_CATEGORY_IN_INVENTORY).
       *    Reading it lower down produced the contradiction this fixes — a screen showing one
       *    category, refusing to change it, and naming a different one in the refusal.
       * 2. The line's own category, chosen by hand or defaulted from the BOM's kind.
       * 3. The automatic answer for its catalogue part — mapped, then keyword, then `Oth`.
       * 4. Nothing: no part, no choice, so no honest answer.
       */
      const ownPartCode =
        line.materialItemType !== null
          ? materialCategoryCodeOf(line.materialItemType, line.materialSpecs)
          : null;
      const materialCategory: QuotationComponent['materialCategory'] | null = ownPartCode
        ? {
            code: ownPartCode,
            // The master stores the CODE; the shared list is what turns it into words. A code
            // the list no longer carries still reads as itself rather than as a blank.
            name: categoryNamesByCode.get(ownPartCode) ?? ownPartCode,
            source: 'inventory',
          }
        : line.chosenCategoryCode && line.chosenCategoryName
          ? {
              code: line.chosenCategoryCode,
              name: line.chosenCategoryName,
              source: line.chosenCategorySetBy ? 'manual' : 'default',
            }
          : componentRow
            ? (materialCategories.get(componentRow.id) ?? {
                code: 'Oth',
                name: 'Other',
                source: 'none',
              })
            : null;
      return {
        id: line.id,
        position: line.position,
        rawMpn: line.rawMpn,
        itemName: line.itemName,
        uom: requestedUomOf(line),
        packaging: requestedPackagingOf(line),
        manufacturerHint: line.manufacturerHint,
        descriptionHint: line.descriptionHint,
        designatorHint: line.designatorHint,
        quantity: line.quantity,
        status: line.status,
        error: line.error,
        materialCode: line.materialCode,
        materialCategory,
        component:
          componentRow && materialCategory
            ? toComponent(componentRow, materialCategory)
            : null,
        offers: lineOffers.map(toOffer),
      };
    }),
  };
};

/** A line's hand-chosen category, as PUT /lines/:lineId/category returns it. */
export const toSetLineCategory = (
  lineId: string,
  category: Pick<MaterialCategoryRow, 'code' | 'name'>,
): SetLineCategoryResult => ({
  lineId,
  materialCategory: { code: category.code, name: category.name, source: 'manual' },
});
