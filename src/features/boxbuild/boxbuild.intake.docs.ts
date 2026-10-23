import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  intakeFileSchema,
  intakeProjectDetailSchema,
  intakeProjectListQuerySchema,
  intakeProjectListSchema,
} from './boxbuild.intake.schema.js';
import {
  createRequirementQueriesSchema,
  requirementQueryListSchema,
  requirementQueryPatchSchema,
  requirementQuerySchema,
} from './boxbuild.queries.schema.js';

const BASE = '/vendor/orgs/{orgId}/boxbuild/intake';

const orgParam = { orgId: z.string().uuid() };
const projectParams = { ...orgParam, projectId: z.string().uuid() };

const GATE_NOTE =
  "Elecbits' requirement intake, on Elecbits' own vendor face (`orgId` is Elecbits). Works on " +
  'DRAFT projects, which the RFQ-gated vendor routes cannot reach (Elecbits becomes a recipient ' +
  'only at submit). Any org other than Elecbits is refused with 403 BOXBUILD_INTAKE_FORBIDDEN; a ' +
  'project whose customer does not hold an ACTIVE link with Elecbits as its vendor is a 404, so ' +
  "other customers' ids do not leak.";

const commonErrors = {
  401: errorResponse('Not authenticated'),
  403: errorResponse(
    'Not a vendor member of the org, missing the permission, or the org is not Elecbits ' +
      '(BOXBUILD_INTAKE_FORBIDDEN)',
  ),
  default: errorResponse('Unexpected error'),
};

/** Swagger for Elecbits' requirement intake. */
export const registerBoxBuildIntakeDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: `${BASE}/projects`,
    tags: ['Box Build'],
    summary:
      "Every linked customer's box build projects, for requirement review (Elecbits)",
    description:
      `${GATE_NOTE} Every phase, newest activity first. \`progress\` is the same arithmetic as ` +
      "the customer's GET …/sections; `queries` counts questions that are not withdrawn by " +
      'status, and `notes` the slot notes.',
    security: [{ bearerAuth: [] }],
    request: { params: z.object(orgParam), query: intakeProjectListQuerySchema },
    responses: {
      200: jsonResponse('A page of projects', intakeProjectListSchema),
      400: errorResponse('Invalid query parameters'),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'get',
    path: `${BASE}/projects/{projectId}`,
    tags: ['Box Build'],
    summary: 'One box build project as Elecbits reviews it (Elecbits)',
    description:
      `${GATE_NOTE} The project DTO the vendor RFQ view reads (with \`customer.id\` / ` +
      '`customer.name` added; no owner-only `origin`), every saved section in the same DTO as ' +
      'the customer reads it, the progress with what is missing, every customer document on the ' +
      'project (named by a saved section, or attached to / answering a query — not every file ' +
      'self-shared onto it) and every query, withdrawn included.',
    security: [{ bearerAuth: [] }],
    request: { params: z.object(projectParams) },
    responses: {
      200: jsonResponse('The project under review', intakeProjectDetailSchema),
      400: errorResponse('Invalid project id'),
      404: errorResponse("Project not found, or not one of Elecbits' active customers"),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'get',
    path: `${BASE}/projects/{projectId}/files/{documentId}`,
    tags: ['Box Build'],
    summary: "Download one of the customer's files on a box build (Elecbits)",
    description:
      `${GATE_NOTE} Returns the file and \`downloadUrl\`, a presigned link valid for a few ` +
      'minutes that downloads (attachment disposition) rather than opening in the tab. Only for ' +
      "a document the project's customer owns that is named in a saved section or in a query's " +
      'attachments or answer files; anything else is 404 ' +
      'BOXBUILD_FILE_NOT_FOUND. Works before submit, unlike the RFQ-gated vendor /files route.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ ...projectParams, documentId: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse('The file and a short-lived download link', intakeFileSchema),
      400: errorResponse('Invalid project or document id'),
      404: errorResponse(
        'Project not found, or no such file on it (BOXBUILD_FILE_NOT_FOUND)',
      ),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${BASE}/projects/{projectId}/queries`,
    tags: ['Box Build'],
    summary: 'Raise gap questions on a box build (Elecbits)',
    description:
      `${GATE_NOTE} One to fifty questions in one call, each created \`open\`. \`boardIndex\` ` +
      'only with a per-board section, within boardsCount. `targetPath` needs a section and must ' +
      'be one of its whitelisted file slots (400 BOXBUILD_FILE_PATH_INVALID) — and, on a ' +
      'per-board section, a boardIndex — because the answer’s files are copied there while the ' +
      'project is a draft. `attachments` must be customer files already on the project — named ' +
      'by a saved section or a query (400 BOXBUILD_FILE_NOT_FOUND) — and each ref is rebuilt ' +
      'from the stored document. A question without `sortOrder` goes after the last one. ' +
      '`isBlocking` defaults to true: an open blocking question refuses the customer’s submit.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object(projectParams),
      body: jsonBody(createRequirementQueriesSchema),
    },
    responses: {
      201: jsonResponse('The questions raised', requirementQueryListSchema),
      400: errorResponse(
        'Body failed validation, a section/board/targetPath that does not fit the project ' +
          '(BOXBUILD_FILE_PATH_INVALID for the slot), or an attachment that is not a file on ' +
          'the project (BOXBUILD_FILE_NOT_FOUND)',
      ),
      404: errorResponse("Project not found, or not one of Elecbits' active customers"),
      409: errorResponse(
        'The project already holds too many queries (BOXBUILD_QUERY_LIMIT)',
      ),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: `${BASE}/projects/{projectId}/queries/{queryId}`,
    tags: ['Box Build'],
    summary: 'Edit, resolve, reopen or withdraw a query (Elecbits)',
    description:
      `${GATE_NOTE} Any mix of field edits, an \`action\` and a \`reviewNote\`, applied ` +
      'together. resolve: open|answered → resolved (stamps who and when). reopen: ' +
      'answered|resolved|withdrawn → open, keeping the previous answer visible — say what is ' +
      'still missing in `reviewNote`. withdraw: open|answered → withdrawn. Any other move is 409 ' +
      'BOXBUILD_QUERY_TRANSITION. Field edits are allowed on any question that is not withdrawn ' +
      '(409 BOXBUILD_QUERY_CLOSED; reopen it in the same call to edit it). A slot note — the ' +
      "customer's own words — takes only resolve / reopen and a review note (409 " +
      'BOXBUILD_QUERY_TRANSITION otherwise).',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ ...projectParams, queryId: z.string().uuid() }),
      body: jsonBody(requirementQueryPatchSchema),
    },
    responses: {
      200: jsonResponse('The query after the change', requirementQuerySchema),
      400: errorResponse(
        'Empty body, a field that failed validation, a section/board/targetPath that does not ' +
          'fit (BOXBUILD_FILE_PATH_INVALID), or an attachment that is not a file on the ' +
          'project (BOXBUILD_FILE_NOT_FOUND)',
      ),
      404: errorResponse('Project or query not found'),
      409: errorResponse(
        'An illegal move, or fields on a slot note (BOXBUILD_QUERY_TRANSITION); or fields on a ' +
          'withdrawn question (BOXBUILD_QUERY_CLOSED)',
      ),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'delete',
    path: `${BASE}/projects/{projectId}/queries/{queryId}`,
    tags: ['Box Build'],
    summary: 'Delete a question (Elecbits)',
    description:
      `${GATE_NOTE} Removes a question Elecbits raised, in any status, answer included — the ` +
      'history keeps a record of it. Prefer withdrawing a question the customer has already ' +
      'answered. A slot note id is a 404: those belong to the customer.',
    security: [{ bearerAuth: [] }],
    request: { params: z.object({ ...projectParams, queryId: z.string().uuid() }) },
    responses: {
      204: { description: 'Deleted' },
      400: errorResponse('Invalid project or query id'),
      404: errorResponse('Project or question not found'),
      ...commonErrors,
    },
  });
};
