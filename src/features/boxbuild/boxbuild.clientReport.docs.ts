import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  clientReportKindSchema,
  customerClientReportListSchema,
  saveBomAnalysisReportSchema,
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
  'characters. The body is read after the permission and RFQ-share checks, up to 2 MB and ' +
  '150,000 JSON values.';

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
 * Swagger for box build client reports — the BOM analysis and VA/VE proposal a vendor publishes
 * beside its client quote, and the customer's read of the published ones. The save is documented
 * once per kind, since each kind's document has its own schema.
 */
export const registerBoxBuildClientReportDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: VENDOR_BASE,
    tags: TAGS,
    summary: "List the vendor org's client reports on a box build project",
    description:
      "The org's reports on the project, at most one of each `kind` (`bom_analysis`, `vave`), " +
      'published or withdrawn: each with its `revision` (sent back as `expectedRevision`), ' +
      '`publishedAt` and `publishedBy` (null once withdrawn), `updatedAt` and the document ' +
      '(`data`: a `BomAnalysisV1` or a `VaveV1`, by kind). Gated by the RFQ share, as the ' +
      'client quote is.',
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
      '`BomAnalysisV1` for `bom_analysis`, a `VaveV1` for `vave`). A withdrawn report is not ' +
      'listed. Read with the same permission as the client quotes.',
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
