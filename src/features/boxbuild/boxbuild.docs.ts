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
  boxbuildFirmwareBoardsSchema,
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
    'A section filled once per board. Sending a project-level section here is a 400.',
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

const SECTION_SCOPE_NOTE =
  'Four of the eight sections describe a BOARD and are filled once per board ' +
  `(${BOXBUILD_BOARD_SECTIONS.join(', ')}); the other four describe the finished ` +
  `product and are filled once (${BOXBUILD_PROJECT_SECTIONS.join(', ')}). The scope is ` +
  'resolved from the section key, so a section sent to the wrong path is refused rather ' +
  'than stored where nothing would read it back.';

export const registerBoxBuildDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'post',
    path: `${BASE}/projects`,
    tags: ['Box Build'],
    summary: 'Create a Box Build project',
    description:
      'Creates a new box build project with production details. `boardsCount` (1-' +
      `${MAX_BOX_BUILD_BOARDS}) is fixed here and decides how many times each per-board ` +
      'section must be filled.',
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
    method: 'put',
    path: `${BASE}/projects/{projectId}/sections/{section}`,
    tags: ['Box Build'],
    summary: 'Save one project-level requirement section (upsert)',
    description:
      `${SECTION_SCOPE_NOTE} Saving replaces the payload rather than merging it, bumps ` +
      '`version`, and refreshes who last touched it. The body is the payload for the ' +
      'named section — see BoxBuildSectionPayload for the eight shapes.',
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
    method: 'put',
    path: `${BASE}/projects/{projectId}/boards/{boardIndex}/sections/{section}`,
    tags: ['Box Build'],
    summary: "Save one board's requirement section (upsert)",
    description:
      `${SECTION_SCOPE_NOTE} \`firmware\` is the exception among the board sections: the ` +
      "board must already be in the project's firmware selection (PUT " +
      '.../firmware-boards), otherwise this is a 409.',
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
    method: 'put',
    path: `${BASE}/projects/{projectId}/firmware-boards`,
    tags: ['Box Build'],
    summary: 'Replace the set of boards that carry firmware',
    description:
      'Not every board has an MCU, so firmware is the one opt-in section: the customer ' +
      'names the boards that need it and then fills one firmware form per named board. ' +
      'The selection is replaced wholesale — an empty array is valid and means no board ' +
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
