import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { MAX_BOX_BUILD_BOARDS } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import {
  BOXBUILD_BOARD_SECTIONS,
  BOXBUILD_PROJECT_SECTIONS,
  BOXBUILD_SECTIONS,
} from './boxbuild-sections/index.js';
import {
  boxbuildBomsSchema,
  boxbuildFirmwareBoardChoicesSchema,
  boxbuildFirmwareBoardsSchema,
  boxbuildProjectBomsSchema,
  boxbuildProjectSchema,
  boxbuildSectionListSchema,
  boxbuildSectionPayloadSchema,
  boxbuildSectionSchema,
  createBoxBuildProjectSchema,
  firmwareBoardSelectionSchema,
  submitRequirementsSchema,
} from './boxbuild.schema.js';

const BASE = '/customer/orgs/{orgId}/boxbuild';

const orgParam = { orgId: z.string().uuid() };

/**
 * `:section` documented as the eight-value enum rather than a free string, so Swagger UI
 * offers a picker and a reader can see the whole set without leaving the page. Split into
 * the two scopes because the two paths accept different halves of it — the board path
 * takes only the four board sections, and the project path only the other four.
 */
const boardSectionParam = z.enum(BOXBUILD_BOARD_SECTIONS).openapi({
  description:
    'A section filled once per board. `firmware` additionally requires the board to be ' +
    'in the project firmware selection, otherwise saving it is a 409. Sending a ' +
    'project-level section here is a 400.',
});

const projectSectionParam = z.enum(BOXBUILD_PROJECT_SECTIONS).openapi({
  description:
    'A section describing the finished product. Sending a per-board section here is a 400.',
});

const boardIndexParam = z.coerce
  .number()
  .int()
  .min(1)
  .max(MAX_BOX_BUILD_BOARDS)
  .openapi({
    description:
      "Which board, 1-based. Must be <= the project's own boardsCount, which is what the " +
      '400 names — this bound is only the hard ceiling.',
  });

const BOM_SCOPE_NOTE =
  'Component Sourcing does NOT carry the BOMs. One electronics BOM and one ' +
  'electro-mechanical BOM cover the whole product however many boards it has, so they ' +
  `are saved once at PATCH ${BASE}/projects/{projectId}/boms; what stays per board is ` +
  'the rest of that stage — grade, priority, safety stock, the alternates policy.';

const FIRMWARE_OPT_IN_NOTE =
  '`firmware` is the one OPT-IN board section: it is owed only for the boards in the ' +
  "project's firmware selection, never for all of them. That selection is made from the " +
  `picker at GET ${BASE}/projects/{projectId}/firmware-boards, which names each board by ` +
  'the Gerber uploaded on its pcbFabrication form, and saved with the PUT beside it.';

const SECTION_SCOPE_NOTE =
  'Four of the eight sections describe a BOARD ' +
  `(${BOXBUILD_BOARD_SECTIONS.join(', ')}); the other four describe the finished ` +
  `product and are filled once (${BOXBUILD_PROJECT_SECTIONS.join(', ')}). All the board ` +
  'sections but `firmware` are owed for EVERY board; firmware only for the boards opted ' +
  'in. The scope is resolved from the section key, so a section sent to the wrong path ' +
  'is refused rather than stored where nothing would read it back.';

export const registerBoxBuildDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'post',
    path: `${BASE}/projects`,
    tags: ['Box Build'],
    summary: 'Create a Box Build project',
    description:
      'Creates a new box build project with production details. `boardsCount` (1-' +
      `${MAX_BOX_BUILD_BOARDS}) is fixed here and decides how many times each per-board ` +
      'section must be filled — except `firmware`, which is owed only for the boards ' +
      'later opted in.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object(orgParam),
      body: jsonBody(createBoxBuildProjectSchema),
    },
    responses: {
      201: jsonResponse('Box Build project created', boxbuildProjectSchema),
      400: errorResponse('Validation error'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: `${BASE}/projects/{id}`,
    tags: ['Box Build'],
    summary: 'Get a Box Build project by ID',
    description:
      'The project row, including the requirement state that lives on it rather than in ' +
      'any section: `firmwareBoardIndexes` (which boards carry firmware) and the three ' +
      'product-wide BOM lists. Neither is reachable through the section paths, so a ' +
      'client rebuilding the form reads them from here.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ ...orgParam, id: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse('Box Build project', boxbuildProjectSchema),
      400: errorResponse('Invalid id'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Box Build project not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: `${BASE}/projects/{projectId}/sections`,
    tags: ['Box Build'],
    summary: 'List every saved requirement section, with completion progress',
    description:
      'Returns all saved sections of the project — both scopes — in the order the form ' +
      'presents them, each carrying its own `boardIndex` (null for a project-level ' +
      'section). `progress` states how many sections this project owes ' +
      `(3 x boardsCount + the firmware selection + ${BOXBUILD_PROJECT_SECTIONS.length}) ` +
      'and names the ones still missing, in the same shape the submit 400 returns.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ ...orgParam, projectId: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse('Sections and progress', boxbuildSectionListSchema),
      400: errorResponse('Invalid project id'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Box Build project not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: `${BASE}/projects/{projectId}/sections/{section}`,
    tags: ['Box Build'],
    summary: 'Get one project-level requirement section',
    description: SECTION_SCOPE_NOTE,
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({
        ...orgParam,
        projectId: z.string().uuid(),
        section: projectSectionParam,
      }),
    },
    responses: {
      200: jsonResponse('The saved section', boxbuildSectionSchema),
      400: errorResponse('Invalid project id, or a per-board section sent to this path'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Unknown section, project not found, or section not saved yet'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: `${BASE}/projects/{projectId}/boards/{boardIndex}/sections/{section}`,
    tags: ['Box Build'],
    summary: "Get one board's requirement section",
    description: SECTION_SCOPE_NOTE,
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({
        ...orgParam,
        projectId: z.string().uuid(),
        boardIndex: boardIndexParam,
        section: boardSectionParam,
      }),
    },
    responses: {
      200: jsonResponse('The saved section', boxbuildSectionSchema),
      400: errorResponse(
        'Invalid project id, boardIndex out of range, or a project-level section sent here',
      ),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Unknown section, project not found, or section not saved yet'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: `${BASE}/projects/{projectId}/sections/{section}`,
    tags: ['Box Build'],
    summary: 'Save one project-level requirement section (upsert)',
    description:
      `${SECTION_SCOPE_NOTE} PATCH because one call fills in a named part of the ` +
      "project's requirement set, never the whole of it — but the part itself is " +
      'written whole: the body REPLACES the stored payload rather than merging into it, ' +
      'so a field left out is a field cleared. Each save bumps `version` and refreshes ' +
      'who last touched it. The body is the payload for the named section — see ' +
      'BoxBuildSectionPayload for the eight shapes.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({
        ...orgParam,
        projectId: z.string().uuid(),
        section: projectSectionParam,
      }),
      body: jsonBody(boxbuildSectionPayloadSchema),
    },
    responses: {
      200: jsonResponse('The saved section', boxbuildSectionSchema),
      400: errorResponse(
        'Payload failed the section schema, or a per-board section sent to this path',
      ),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Unknown section, or project not found'),
      409: errorResponse('Requirements have already been submitted'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: `${BASE}/projects/{projectId}/boards/{boardIndex}/sections/{section}`,
    tags: ['Box Build'],
    summary: "Save one board's requirement section (upsert)",
    description:
      `${SECTION_SCOPE_NOTE} As at the project-scoped path, the body REPLACES the stored ` +
      'payload rather than merging into it, so a field left out is a field cleared. ' +
      `${FIRMWARE_OPT_IN_NOTE} Saving firmware for a board outside that selection is a ` +
      '409 rather than a 400: the board is real, it simply has not been opted in. ' +
      `${BOM_SCOPE_NOTE}`,
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({
        ...orgParam,
        projectId: z.string().uuid(),
        boardIndex: boardIndexParam,
        section: boardSectionParam,
      }),
      body: jsonBody(boxbuildSectionPayloadSchema),
    },
    responses: {
      200: jsonResponse('The saved section', boxbuildSectionSchema),
      400: errorResponse(
        'Payload failed the section schema, boardIndex out of range, or a project-level ' +
          'section sent here',
      ),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Unknown section, or project not found'),
      409: errorResponse(
        'Board not selected for firmware, or requirements already submitted',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: `${BASE}/projects/{projectId}/boms`,
    tags: ['Box Build'],
    summary: "Save the product's BOMs (once for all boards)",
    description:
      'The electronics BOM and the electro-mechanical BOM, filled ONCE for the whole ' +
      'project rather than once per board: a box with four PCBs still has one of each. ' +
      "They used to sit inside every board's `componentProcurement` payload, which made " +
      '`boardsCount` copies of one document with nothing to say which was authoritative. ' +
      'Everything else that stage collects — grade, priority, safety stock, the ' +
      'alternates policy — does vary per board and stays at the section paths. ' +
      '`customerElectronicBomFiles` is the half of the electronics BOM the customer ' +
      'supplies under HYBRID sourcing; it lives here because it is a half of THIS ' +
      'document, and the split is drawn once for the product. Each field is a list of ' +
      'references to files already uploaded through POST ' +
      '/orgs/{orgId}/uploads/boxbuild-attachment — the bytes never travel in this body. ' +
      'All three default to `[]`, so this REPLACES rather than merges: sending only ' +
      '`electronicBomFiles` clears the other two.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ ...orgParam, projectId: z.string().uuid() }),
      body: jsonBody(boxbuildBomsSchema),
    },
    responses: {
      200: jsonResponse('The stored BOMs', boxbuildProjectBomsSchema),
      400: errorResponse('Invalid project id, or a file reference failed validation'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Box Build project not found'),
      409: errorResponse('Requirements have already been submitted'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: `${BASE}/projects/{projectId}/firmware-boards`,
    tags: ['Box Build'],
    summary: 'The firmware board picker, with each board named by its Gerber',
    description:
      'Everything the "which boards carry firmware?" multi-select needs to render. One ' +
      'entry per board 1..boardsCount — including boards whose pcbFabrication form is ' +
      'untouched, since firmware may be chosen before fabrication is filled in — each ' +
      'carrying whether it is currently opted in and the Gerber the customer uploaded ' +
      'for it, so the checkbox can read "Board 2 — controller-rev-c.zip" instead of ' +
      '"Board 2". The Gerber is resolved server-side because the fabrication payload has ' +
      'two accepted shapes that put it in different places. `gerberFiles` is empty when ' +
      'that board has no Gerber yet; `pcbFabricationSaved` is what separates an untouched ' +
      'form from a saved one with nothing attached. Whatever is selected here is then ' +
      `sent to PUT ${BASE}/projects/{projectId}/firmware-boards.`,
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ ...orgParam, projectId: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse('The picker', boxbuildFirmwareBoardChoicesSchema),
      400: errorResponse('Invalid project id'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Box Build project not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'put',
    path: `${BASE}/projects/{projectId}/firmware-boards`,
    tags: ['Box Build'],
    summary: 'Replace the set of boards that carry firmware',
    description:
      'Not every board has an MCU, so firmware is the one opt-in section: the customer ' +
      'names the boards that need it and then fills one firmware form per named board. ' +
      `The boards to choose from come from GET ${BASE}/projects/{projectId}/firmware-boards, ` +
      'which labels each one with its Gerber — index alone is not something a customer ' +
      'can answer. The selection is replaced wholesale — an empty array is valid and means no board ' +
      'needs firmware. **Narrowing the selection deletes the firmware sections of the ' +
      'deselected boards**, in the same transaction; the response names them in ' +
      '`deletedBoardIndexes` so the UI can warn before the rows are gone from the next read.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ ...orgParam, projectId: z.string().uuid() }),
      body: jsonBody(firmwareBoardSelectionSchema),
    },
    responses: {
      200: jsonResponse('The new selection', boxbuildFirmwareBoardsSchema),
      400: errorResponse('Invalid project id, or an index outside 1..boardsCount'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Box Build project not found'),
      409: errorResponse('Requirements have already been submitted'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${BASE}/projects/{projectId}/submit-requirements`,
    tags: ['Box Build'],
    summary: 'Submit the requirement gathering form',
    description:
      'Closes requirement gathering: sets `phase` to REQUIREMENTS_SUBMITTED, stamps ' +
      '`requirementsSubmittedAt`, persists `ndaRequired` and moves every draft section to ' +
      '`submitted` — all in one transaction. Refused with 400 unless every required ' +
      'section exists; the error carries `details.missing` in the same ' +
      '`{ section, boardIndex }` shape as `progress.missing`, so the client can show the ' +
      'same list it could have shown before the button was pressed.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ ...orgParam, projectId: z.string().uuid() }),
      body: jsonBody(submitRequirementsSchema),
    },
    responses: {
      200: jsonResponse('The submitted project', boxbuildProjectSchema),
      400: errorResponse('Required sections are still missing'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Box Build project not found'),
      409: errorResponse('Requirements have already been submitted'),
      default: errorResponse('Unexpected error'),
    },
  });

  // Registered so the eight section payload shapes get their own component in the doc;
  // the save paths reference it from their request bodies above.
  registry.register('BoxBuildSectionKey', z.enum(BOXBUILD_SECTIONS));
};
