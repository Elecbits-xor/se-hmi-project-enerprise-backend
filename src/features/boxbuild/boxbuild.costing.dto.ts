import type {
  BoxBuildClientTerms,
  BoxBuildCostingSheetRow,
  CostingCheckRecord,
} from '../../db/schema/index.js';
import { toDecimal } from '../../shared/helpers/money.js';
import type { ClientSheetPricing } from './boxbuild.costing.client.js';
import type {
  CostingSheetListRow,
  CostingSheetView,
} from './boxbuild.costing.repository.js';
import type {
  ClientQuoteState,
  CostingSheet,
  CostingSheetListItem,
} from './boxbuild.costing.schema.js';

/**
 * Pure row -> response mappers for costing sheets. The return types are the `z.infer<>` DTOs, so
 * a schema change fails to compile here until the mapper follows — including `data` and `result`,
 * whose stored types are the engine's own.
 */

type CostingCheck = NonNullable<CostingSheet['check']>;

const toIso = (date: Date | null): string | null => (date ? date.toISOString() : null);

/** The stored check, without the checker's membership id (the name is what a reader needs). */
export const toCostingCheck = (c: CostingCheckRecord): CostingCheck => ({
  ranAt: c.ranAt,
  ranBy: { name: c.ranBy.name },
  autoChecks: c.autoChecks,
  manualChecks: c.manualChecks,
  verdict: c.verdict,
  note: c.note,
});

/** Everything a sheet response carries beside its workbook. */
const toHeader = (
  s: Omit<CostingSheetView, 'data' | 'result'>,
): Omit<CostingSheet, 'data' | 'result'> => ({
  id: s.id,
  projectId: s.projectId,
  vendorOrgId: s.vendorOrgId,
  title: s.title,
  skuCode: s.skuCode,
  templateKey: s.templateKey,
  stage: s.stage,
  revision: s.revision,
  check: s.checkResult ? toCostingCheck(s.checkResult) : null,
  sentRevision: s.sentRevision,
  // A member who left (membership set null) reads as nobody; one who never set a name keeps the
  // slot with a null name, so the client can still say "prepared".
  preparedBy: s.preparedByMembershipId ? { name: s.preparedByName } : null,
  checkedBy: s.checkedByMembershipId ? { name: s.checkedByName } : null,
  checkedAt: toIso(s.checkedAt),
  sentAt: toIso(s.sentAt),
  createdAt: s.createdAt.toISOString(),
  updatedAt: s.updatedAt.toISOString(),
});

export const toCostingSheet = (s: CostingSheetView): CostingSheet => ({
  ...toHeader(s),
  data: s.data,
  result: s.result,
});

export const toCostingSheetListItem = (s: CostingSheetListRow): CostingSheetListItem => ({
  ...toHeader(s),
  summary: {
    unitPriceUsd: s.summary.unitPriceUsd,
    totalCostUsd: s.summary.totalCostUsd,
    contractValueUsd: s.summary.contractValueUsd,
    nreTotalUsd: s.summary.nreTotalUsd,
    volume: s.inputs.volume,
    fxInrPerUsd: s.inputs.fxInrPerUsd,
    bomLineCount: s.bomLineCount,
  },
});

/** One SKU's customer prices as decimal strings — what the client terms store and the preview
 *  shows. Prices only: the sub-lines' sourced costs and margin never leave the pricing. */
export const toClientTermsSheet = (
  sheet: Pick<BoxBuildCostingSheetRow, 'id' | 'revision' | 'skuCode' | 'title'>,
  pricing: ClientSheetPricing,
): BoxBuildClientTerms['sheets'][number] => ({
  sheetId: sheet.id,
  revision: sheet.revision,
  skuCode: sheet.skuCode,
  title: sheet.title,
  volume: pricing.volume,
  unitPrice: toDecimal(pricing.unitPrice),
  categoryPrices: {
    component_procurement: toDecimal(pricing.categories.component_procurement.quotedUnit),
    pcb_fabrication: toDecimal(pricing.categories.pcb_fabrication.quotedUnit),
    pcb_assembly: toDecimal(pricing.categories.pcb_assembly.quotedUnit),
    firmware_programming: toDecimal(pricing.categories.firmware_programming.quotedUnit),
    enclosure_manufacturing: toDecimal(
      pricing.categories.enclosure_manufacturing.quotedUnit,
    ),
    product_assembly: toDecimal(pricing.categories.product_assembly.quotedUnit),
    testing_validation: toDecimal(pricing.categories.testing_validation.quotedUnit),
    packaging_logistics: toDecimal(pricing.categories.packaging_logistics.quotedUnit),
  },
  contractValue: toDecimal(pricing.contractValue),
  nre: pricing.nre.map((line) => ({
    item: line.item,
    amount: toDecimal(line.amount),
    status: line.status,
  })),
  nreTotal: toDecimal(pricing.nreTotal),
});

/**
 * Where this org's costing stands with the customer. `terms` are the forwarded offer's client
 * terms (null when nothing is forwarded or it was priced by hand).
 *
 * Stale when the customer's quote no longer matches the sheets: a sheet in it was reopened (its
 * revision moved on, or it is no longer `sent`), or a sheet still marked `sent` is not in it —
 * the forward was withdrawn or replaced by hand.
 */
export const toClientQuoteState = (
  sheets: Pick<BoxBuildCostingSheetRow, 'id' | 'stage' | 'revision'>[],
  forwardedOfferId: string | null,
  terms: BoxBuildClientTerms | null,
): ClientQuoteState => {
  const sent = terms?.sheets ?? [];
  const sentRevisions = Object.fromEntries(sent.map((s) => [s.sheetId, s.revision]));
  const byId = new Map(sheets.map((sheet) => [sheet.id, sheet]));
  const quoteMovedOn = sent.some((s) => {
    const sheet = byId.get(s.sheetId);
    return !sheet || sheet.stage !== 'sent' || sheet.revision !== s.revision;
  });
  const sentButNotQuoted = sheets.some(
    (sheet) => sheet.stage === 'sent' && sentRevisions[sheet.id] === undefined,
  );
  return {
    forwardedOfferId,
    sentAt: terms?.sentAt ?? null,
    sheetIds: sent.map((s) => s.sheetId),
    sentRevisions,
    isStale: quoteMovedOn || sentButNotQuoted,
  };
};
