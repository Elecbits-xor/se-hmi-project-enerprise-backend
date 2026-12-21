import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  clientReportKindSchema,
  customerClientReportListSchema,
  saveBenchmarkReportSchema,
  saveBomAnalysisReportSchema,
  saveBomRecordReportSchema,
  saveCostingReportSchema,
  saveProductionRecordReportSchema,
  saveTimelineReportSchema,
  saveVaveReportSchema,
  vendorClientReportListSchema,
  vendorClientReportResponseSchema,
} from './boxbuild.clientReport.schema.js';

const VENDOR_BASE = '/vendor/orgs/{orgId}/boxbuild/projects/{projectId}/client-reports';
const CUSTOMER_PATH =
  '/customer/orgs/{orgId}/boxbuild/projects/{projectId}/client-reports';

const projectParams = z.object({
  orgId: z.string().uuid(),
  projectId: z.string().uuid(),
});
const kindParams = projectParams.extend({ kind: clientReportKindSchema });

const TAGS = ['Box Build'];
const SECURITY = [{ bearerAuth: [] }];

// The gate every vendor client report route shares, documented once.
const gateErrors = {
  401: errorResponse('Missing, invalid, or expired token'),
  403: errorResponse(
    'Not a vendor member of this org, lacking the permission (saving and withdrawing are owner-held unless delegated, as publishing the client quote is), or the project is no longer shared with it (RFQ_ACCESS_REVOKED)',
  ),
  default: errorResponse('Unexpected error'),
};
const PROJECT_404 = 'Project not shared with this vendor, or not a box build project';

const SAVE_DESCRIPTION =
  'Stores the report of this kind whole and publishes it in the same step: the first save ' +
  'creates it at revision 1 (201), every later one replaces it as revision + 1 (200), and ' +
  'either way `publishedAt` is now and the customer reads it from then on. With ' +
  '`expectedRevision` the save only applies over that revision (409 ' +
  'BOXBUILD_CLIENT_REPORT_STALE with the stored revision in `details.revision`, null when there ' +
  'is none yet); without it the save replaces whatever is stored. The document is strict: a ' +
  'key it does not name is refused, so nothing beyond these fields (no supplier names, ' +
  'competing quotes or supplier contacts) can be stored. Strings are trimmed and bounded and ' +
  'may not contain U+0000 or an unpaired surrogate; links are https:// only, at most 1000 ' +
  "characters (2000 for a cost review's sources). The body is read after the permission and " +
  'RFQ-share checks, up to 2 MB and 150,000 JSON values.';

const saveResponses = {
  200: jsonResponse(
    'The report replaced and published',
    vendorClientReportResponseSchema,
  ),
  201: jsonResponse('The report created and published', vendorClientReportResponseSchema),
  400: errorResponse(
    'Invalid project id or kind, malformed JSON, or the body failed validation: `details.issues` lists up to 50 problems as { path, message } and `details.total` counts them all',
  ),
  404: errorResponse(PROJECT_404),
  409: errorResponse(
    'The report moved on since `expectedRevision` was read (BOXBUILD_CLIENT_REPORT_STALE, details.revision)',
  ),
  413: errorResponse(
    'The body is larger than 2 MB (BODY_LIMIT) or holds too many values (BODY_TOO_COMPLEX)',
  ),
  ...gateErrors,
};

/**
 * Swagger for box build client reports — the BOM analysis, VA/VE proposal, costing, market
 * benchmark, project timeline, as-built BOM and production record a vendor publishes to the
 * customer, and the customer's read of the published ones. The save is documented once per kind, since each kind's document
 * has its own schema.
 */
export const registerBoxBuildClientReportDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: VENDOR_BASE,
    tags: TAGS,
    summary: "List the vendor org's client reports on a box build project",
    description:
      "The org's reports on the project, at most one of each `kind` (`bom_analysis`, `vave`, " +
      '`costing`, `benchmark`, `timeline`, `bom_record`, `production_record`), published or ' +
      'withdrawn: each with its `revision` (sent back as `expectedRevision`), `publishedAt` and ' +
      '`publishedBy` (null once withdrawn), `updatedAt` and the document (`data`: a ' +
      '`BomAnalysisV1`, `VaveV1`, `CostingV1`, `BenchmarkV1`, `TimelineV1`, `BomRecordV1` or ' +
      '`ProductionRecordV1`, by kind). Gated by the RFQ share, as the client quote is.',
    security: SECURITY,
    request: { params: projectParams },
    responses: {
      200: jsonResponse("The org's client reports", vendorClientReportListSchema),
      400: errorResponse('Invalid project id'),
      404: errorResponse(PROJECT_404),
      ...gateErrors,
    },
  });

  registry.registerPath({
    method: 'put',
    path: `${VENDOR_BASE}/bom_analysis`,
    tags: TAGS,
    summary: 'Save and publish the BOM analysis report (owner)',
    description:
      `${SAVE_DESCRIPTION} \`data\` is a \`BomAnalysisV1\`: 1-8 \`variants\` with unique ` +
      'keys, a `summary` (≤ 30 categories, ≤ 20 top cost drivers) and ≤ 500 `lines`, each with ' +
      '1-40 approved MPNs, and `qtyPerVariant` and `costPerVariantInr` holding one value per ' +
      'variant, in `variants` order.',
    security: SECURITY,
    request: { params: projectParams, body: jsonBody(saveBomAnalysisReportSchema) },
    responses: saveResponses,
  });

  registry.registerPath({
    method: 'put',
    path: `${VENDOR_BASE}/vave`,
    tags: TAGS,
    summary: 'Save and publish the VA/VE report (owner)',
    description:
      `${SAVE_DESCRIPTION} \`data\` is a \`VaveV1\`: ≤ 8 KPIs, ≤ 3 \`phases\` (A, B, C, ` +
      'each once), ≤ 30 initiatives, the BOM alternates table (≤ 20 rows and its total) or null, ' +
      '≤ 12 levers and ≤ 8 roadmap steps.',
    security: SECURITY,
    request: { params: projectParams, body: jsonBody(saveVaveReportSchema) },
    responses: saveResponses,
  });

  registry.registerPath({
    method: 'put',
    path: `${VENDOR_BASE}/costing`,
    tags: TAGS,
    summary: 'Save and publish the costing report (owner)',
    description:
      `${SAVE_DESCRIPTION} \`data\` is a \`CostingV1\`, money in INR: the product and the ` +
      'headline unit price; the cost-wise `breakup` at one volume (1-10 groups of 1-20 items, ' +
      'whose amounts sum to `totalInr` within ±1); the commodity-wise `commodities` (1-20 ' +
      'items summing to `totalInr` within ±1, each with ≤ 40 children that are not summed); ' +
      '`volumePricing` (2-12 points, volumes strictly ascending); and the optional ' +
      '`priceBridge` (1-12 steps, each a saving), `volumeTimeline` (1-12 points of lead time) ' +
      'and `nre` (1-30 items), each null when absent; ≤ 20 notes. Group keys, the item keys of ' +
      'a group and commodity keys are each unique.',
    security: SECURITY,
    request: { params: projectParams, body: jsonBody(saveCostingReportSchema) },
    responses: saveResponses,
  });

  registry.registerPath({
    method: 'put',
    path: `${VENDOR_BASE}/benchmark`,
    tags: TAGS,
    summary: 'Save and publish the market benchmark report (owner)',
    description:
      `${SAVE_DESCRIPTION} \`data\` is a \`BenchmarkV1\`: the summary (1-12 observations), ` +
      '≤ 4 methodology streams, 1-16 `devices` with unique keys (tag T for a teardown, S for a ' +
      'spec sheet; `imageUrl` an https:// link or a base64 PNG, JPEG or WebP data URI), ≤ 6 ' +
      '`comparisons` (unique keys; 1-16 `deviceKeys`, each the key of a device and listed ' +
      'once; 1-40 rows, each with one value per device key), and `pricing`, `bom`, `product` ' +
      'and `report` (the full report as a document id), each null when absent; ≤ 12 ' +
      'regulatory rows, ≤ 8 observation sections and ≤ 6 value-engineering ideas. ' +
      '`costReview`, the unit cost review, may be absent (as in revisions saved before it ' +
      'existed) or null. In it, money in INR: ≤ 6 `references` with unique keys and 1-6 ' +
      'summary paragraphs; then `reduction`, `increase`, `marketIndex`, `costComparison`, ' +
      '`features`, `advantages` and `sources`, each null when absent. Within ±1, the ' +
      "`reduction` rows' savings take `fromInr` down to `toInr`, the `increase` items take " +
      "`fromInr` up to `toInr`, and the `marketIndex` rows' `fullImpactInr` take `baseInr` up " +
      'to `indexedInr`. Reduction row keys, increase group keys, increase item keys (across ' +
      'its groups), comparison row keys and feature column keys are each unique. Every ' +
      '`costComparison` row that is not `isOwn` holds one step per `stepLabels` entry, and ' +
      'every `features` row one value per column (2-8 columns); at most one comparison row ' +
      'and one feature column is `isOwn`.',
    security: SECURITY,
    request: { params: projectParams, body: jsonBody(saveBenchmarkReportSchema) },
    responses: saveResponses,
  });

  registry.registerPath({
    method: 'put',
    path: `${VENDOR_BASE}/timeline`,
    tags: TAGS,
    summary: 'Save and publish the project timeline report (owner)',
    description:
      `${SAVE_DESCRIPTION} \`data\` is a \`TimelineV1\`: the status date \`asOf\` (the ` +
      'chart\'s "today"), the `milestone` the plan builds to (null when absent), 1-12 ' +
      '`workstreams` with unique keys, each with 1-20 items, and ≤ 10 notes. An item key is ' +
      'unique across the whole document. Statuses are `done`, `in_progress`, `under_review`, ' +
      '`pending` or `planned`. Dates are YYYY-MM-DD: an item with `startDate` and `endDate` is ' +
      'a bar, one with only `endDate` a milestone marker, and one with neither is undated; ' +
      '`startDate` needs an `endDate` and may not come after it, on an item and on the ' +
      "milestone. Each item has ≤ 12 `steps`, and keeps the plan's own wording in " +
      '`dateLabel` and `duration`.',
    security: SECURITY,
    request: { params: projectParams, body: jsonBody(saveTimelineReportSchema) },
    responses: saveResponses,
  });

  registry.registerPath({
    method: 'put',
    path: `${VENDOR_BASE}/bom_record`,
    tags: TAGS,
    summary: 'Save and publish the as-built BOM record (owner)',
    description:
      `${SAVE_DESCRIPTION} \`data\` is a \`BomRecordV1\`, the bill of materials of a build ` +
      'already made: the status date `asOf`, ≤ 16 headline `facts`, 1-6 `sections` with unique ' +
      'keys (the PCBA, the box build parts, the packing), each with 1-500 `lines` (ref des, ' +
      'make, MPN, quantity per unit and ≤ 5 alternates; no prices), ≤ 30 `revisions` with ' +
      'unique keys (`as_built`, `superseded` or `reference`, each with ≤ 10 links), ≤ 50 ' +
      'accepted `deviations`, ≤ 300 `documents` and ≤ 10 notes. Makes are manufacturers; who ' +
      'supplied a part belongs in the vendor record, not here.',
    security: SECURITY,
    request: { params: projectParams, body: jsonBody(saveBomRecordReportSchema) },
    responses: saveResponses,
  });

  registry.registerPath({
    method: 'put',
    path: `${VENDOR_BASE}/production_record`,
    tags: TAGS,
    summary: 'Save and publish the production record (owner)',
    description:
      `${SAVE_DESCRIPTION} \`data\` is a \`ProductionRecordV1\`, the record of a build ` +
      'already made: the status date `asOf`, the build `period` (null when unknown), ≤ 16 ' +
      '`facts`, 1-30 `stages` in line order (dates, stations, unit counts with passed, failed ' +
      'and pending, whether each unit can be looked up by its serial there, ≤ 40 links), ≤ 20 ' +
      '`process` entries with ≤ 30 metrics each, ≤ 30 lot `inspections`, ≤ 30 `dispatches`, ≤ 50 ' +
      'design-validation `tests`, ≤ 300 `documents` and ≤ 10 notes. Results are `pass`, `fail`, ' +
      '`partial` or `info`. Keys are unique per list; `startDate` needs an `endDate` and may ' +
      'not come after it, on the period and on each stage.',
    security: SECURITY,
    request: { params: projectParams, body: jsonBody(saveProductionRecordReportSchema) },
    responses: saveResponses,
  });

  registry.registerPath({
    method: 'delete',
    path: `${VENDOR_BASE}/{kind}`,
    tags: TAGS,
    summary: 'Withdraw a client report from the customer (owner)',
    description:
      'Takes the report of this kind back: the customer no longer sees it. The document and its ' +
      'revision are kept, and the next save publishes again. No body.',
    security: SECURITY,
    request: { params: kindParams },
    responses: {
      200: jsonResponse(
        'The report, no longer published',
        vendorClientReportResponseSchema,
      ),
      400: errorResponse('Invalid project id or kind'),
      404: errorResponse(
        `${PROJECT_404}, or this org has no report of this kind on it (BOXBUILD_CLIENT_REPORT_NOT_FOUND)`,
      ),
      409: errorResponse(
        'The report is already withdrawn (BOXBUILD_CLIENT_REPORT_NOT_PUBLISHED, details.revision)',
      ),
      ...gateErrors,
    },
  });

  registry.registerPath({
    method: 'get',
    path: CUSTOMER_PATH,
    tags: TAGS,
    summary:
      'List the client reports vendors have published on a box build project (customer)',
    description:
      "Every PUBLISHED report on the caller org's project, newest publish first: its `kind`, " +
      'the vendor org, title, `revision`, `publishedAt` and the document (`data`: a ' +
      '`BomAnalysisV1` for `bom_analysis`, a `VaveV1` for `vave`, a `CostingV1` for `costing`, ' +
      'a `BenchmarkV1` for `benchmark`, a `TimelineV1` for `timeline`, a `BomRecordV1` for ' +
      '`bom_record`, a `ProductionRecordV1` for `production_record`). A withdrawn report is ' +
      'not listed. Read with the same permission as the client quotes.',
    security: SECURITY,
    request: { params: projectParams },
    responses: {
      200: jsonResponse('The published client reports', customerClientReportListSchema),
      400: errorResponse('Invalid project id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of this organization, or lacking the permission'),
      404: errorResponse('Box build project not found for this organization'),
      default: errorResponse('Unexpected error'),
    },
  });
};
