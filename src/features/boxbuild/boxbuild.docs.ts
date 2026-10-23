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
  addSourcingSectionSchema,
  engagementModeSchema,
  boxbuildFirmwareBoardChoicesSchema,
  boxbuildFirmwareBoardsSchema,
  boxbuildProjectSchema,
  boxbuildSectionListSchema,
  boxbuildSectionPayloadSchema,
  boxbuildSectionDetailSchema,
  boxbuildSectionSchema,
  boxbuildVendorSpecSaveResultSchema,
  createBoxBuildProjectSchema,
  firmwareBoardSelectionSchema,
  ownBoxbuildProjectSchema,
  submitRequirementsSchema,
  vendorSpecSaveDocsSchema,
} from './boxbuild.schema.js';
import {
  sectionFileRemoveSchema,
  sectionFilesAttachSchema,
} from './boxbuild.queries.schema.js';
import { sectionFilePaths } from './boxbuild-sections/section-file-paths.js';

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
  'Component Sourcing is project-scoped and carries the BOM files. `bomSets` is an ' +
  'array of electronics + electro-mechanical pairs (plus the HYBRID customer half): ' +
  'one set covers every board; the customer adds another set when a board has its ' +
  'own. Saving that section writes the pairs onto the project row in the same ' +
  'transaction, which is why GET project also returns `bomSets`. That mirror always holds the ' +
  "ORIGINAL spec: a vendor's own copy of the section (see the vendor-specs paths) never writes it.";

const FIRMWARE_OPT_IN_NOTE =
  '`firmware` is the one OPT-IN board section: it is owed only for the boards in the ' +
  "project's firmware selection, never for all of them. That selection is made from the " +
  `picker at GET ${BASE}/projects/{projectId}/firmware-boards, which names each board by ` +
  'the Gerber uploaded on its pcbFabrication form, and saved with the PUT beside it.';

const SECTION_LOCK_NOTE =
  'Before submission a section is edited here directly. Submitting FREEZES it as the original ' +
  'spec every vendor was handed and quoted against: after that this path always refuses (409, ' +
  'BOXBUILD_SECTION_FROZEN), whether or not a vendor has asked for changes. A change a vendor ' +
  "asked for is instead saved as that vendor's OWN copy, one vendor at a time, at PATCH " +
  `${BASE}/projects/{projectId}/sections/{section}/vendor-specs (or its per-board twin) — ` +
  "so it never disturbs another vendor's approval or forwarded quote. Which sections each " +
  `vendor is asking about is \`vendors[].reopenedSections\` on GET ${BASE}/projects/{projectId}/reviews.`;

const VENDOR_SPEC_NOTE =
  "Answers ONE vendor's request for changes: the body is the whole section as that vendor should " +
  'now read it, saved as its own copy. The original spec is left untouched, and so is every other ' +
  "vendor's spec, verdict and forwarded quote — none of them were priced against what changed. " +
  'The copy starts one version above the original and rises by one on every save; the vendor ' +
  'sees it, and its earlier verdict is then reported as out of date (`sectionChangedSinceReview`) ' +
  'until it reviews the section again. Only a vendor whose verdict on the section is ' +
  '`changes_requested` or `rejected` can be answered (400, BOXBUILD_VENDOR_NOT_ASKING). ' +
  'If that vendor has forwarded a quote it is WITHDRAWN in the same transaction — it was priced ' +
  'against the old spec — and only an owner may do that (409, BOXBUILD_FORWARD_LOCKED for a ' +
  'member); `forwardWithdrawn` in the response says whether it happened. Refused once a quote is ' +
  'accepted (409, BOXBUILD_QUOTE_ACCEPTED_LOCKED) or a PO/PI is live (409, PO_PI_ACTIVE), and ' +
  'before submission (409, BOXBUILD_REQUIREMENTS_NOT_SUBMITTED), when the section is edited ' +
  'directly instead.';

const SPEC_OF_RECORD_NOTE =
  'SPEC OF RECORD: until a vendor commits, this returns the ORIGINAL the customer submitted ' +
  '(`specSource: original`). Once a vendor has ACCEPTED the PO — agreement status ' +
  '`po_accepted`, `pi_issued` or `pi_accepted` — the project is built to THAT vendor’s spec, so ' +
  'the read follows it: a section the customer changed in answer to one of that vendor’s change ' +
  'requests comes back as that vendor’s copy (`specSource: vendor_copy`, `specVendorOrgId` set, ' +
  'and `version` is the copy’s), while a section it never got a copy of is unchanged. A rejected ' +
  'or cancelled agreement puts the read back on the original. The section LIST always shows the ' +
  'originals, so the two can disagree once a project is committed.';

const SECTION_SCOPE_NOTE =
  'Three of the eight sections describe a BOARD ' +
  `(${BOXBUILD_BOARD_SECTIONS.join(', ')}); the other five describe the finished ` +
  `product and are filled once (${BOXBUILD_PROJECT_SECTIONS.join(', ')}). All the board ` +
  'sections but `firmware` are owed for EVERY board; firmware only for the boards opted ' +
  'in. The scope is resolved from the section key, so a section sent to the wrong path ' +
  'is refused rather than stored where nothing would read it back.';

const SECTION_FILE_PATHS_NOTE =
  'The slots each section accepts, by `path`: ' +
  BOXBUILD_SECTIONS.map(
    (section) => `${section}: ${sectionFilePaths(section).join(', ')}`,
  ).join('; ') +
  '. `files.gerberFiles` and `files.bootVerificationScript` hold ONE file: an attach replaces ' +
  'what is there and must send exactly one, and the Gerber is mirrored to `fileData`. ' +
  '`files.pcbStackUpDocument` is mirrored to `pcbConfig.stackUpFiles` when `pcbConfig` exists. ' +
  '`bomSets.0.*` creates the first BOM set (three empty lists) if the form has none; the ' +
  'single-BOM alternates list exists only on a non-HYBRID component sourcing form and the ' +
  '`*ForElecbitsBom` / `*ForCustomerBom` lists only on a HYBRID one; `labeling.brandingArtwork` ' +
  'needs the enclosure saved with `labeling`. Anything else is 400 BOXBUILD_FILE_PATH_INVALID.';

const SECTION_FILES_NOTE =
  "Fills one file slot of a SAVED section from outside the form (the requirement checklist's " +
  'upload button). The body names the slot and the files; the server reads the stored payload ' +
  'under a row lock, appends the files (skipping documents already there), runs the merged ' +
  "payload through the section's own schema and the same ownership check as a form save, and " +
  'upserts it — `version` bumps and the files are self-shared onto the project, exactly as if ' +
  'the form had saved them. The client never sends a payload here. Files already in the slot ' +
  'change nothing and do not bump the version. Draft only, with every check a form save runs: ' +
  '409 BOXBUILD_SECTION_FROZEN once submitted, BOXBUILD_IN_PRODUCTION, BOXBUILD_SECTION_NOT_SOURCED, ' +
  'and the board scope. 404 BOXBUILD_SECTION_NOT_SAVED when the section has no row yet — send ' +
  `the customer to the form. ${SECTION_FILE_PATHS_NOTE}`;

const SECTION_FILE_REMOVE_NOTE =
  'Takes one document out of one file slot of a saved section — and out of its mirror ' +
  '(`fileData` for the Gerber, `pcbConfig.stackUpFiles` for the stack-up) — then saves the ' +
  'section through the same path and checks as an attach. A document that is not in the slot ' +
  'changes nothing. The file itself stays in the library and on the project; delete it through ' +
  'the uploads route if it should go. POST rather than DELETE because the body carries the ' +
  `document id. ${SECTION_FILE_PATHS_NOTE}`;

export const registerBoxBuildDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'post',
    path: `${BASE}/projects`,
    tags: ['Box Build'],
    summary: 'Create a Box Build project',
    description:
      'Creates a new box build project with production details. `boardsCount` (1-' +
      `${MAX_BOX_BUILD_BOARDS}) is fixed here and decides how many times each per-board ` +
      'section must be filled. `firmware` starts selected for every board and is owed ' +
      'only for the boards left in that selection. `ndaRequired` is not asked here; it ' +
      'is the checkbox on submit-requirements and defaults to false until then.',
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
      'any section: `firmwareBoardIndexes` (which boards carry firmware) and `bomSets` ' +
      '(the BOM pairs mirrored from the Component Sourcing save). Neither is reachable ' +
      'through a path of its own, so a client rebuilding the form reads them from here. ' +
      '`bomSets` is the ORIGINAL spec; a vendor-specific copy never changes it.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ ...orgParam, id: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse('Box Build project', ownBoxbuildProjectSchema),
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
      `(2 x boardsCount + the firmware selection + ${BOXBUILD_PROJECT_SECTIONS.length} for a ` +
      'manufacturing project; only the rows of the opened stages for a sourcing one) ' +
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
    description: `${SECTION_SCOPE_NOTE} ${SPEC_OF_RECORD_NOTE}`,
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({
        ...orgParam,
        projectId: z.string().uuid(),
        section: projectSectionParam,
      }),
    },
    responses: {
      200: jsonResponse('The section, and whose spec it is', boxbuildSectionDetailSchema),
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
    description: `${SECTION_SCOPE_NOTE} ${SPEC_OF_RECORD_NOTE}`,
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
      200: jsonResponse('The section, and whose spec it is', boxbuildSectionDetailSchema),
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
      `BoxBuildSectionPayload for the eight shapes. ${BOM_SCOPE_NOTE} ${SECTION_LOCK_NOTE}`,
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
        'Payload failed the section schema, a per-board section sent to this path, or a ' +
          "file reference names a document that is not this organization's " +
          '(BOXBUILD_FILE_NOT_FOUND, with details.missing)',
      ),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Unknown section, or project not found'),
      409: errorResponse(
        'Requirements are submitted, so the original spec is frozen (BOXBUILD_SECTION_FROZEN); ' +
          "save the vendor's copy at the vendor-specs path instead. Or production has started (BOXBUILD_IN_PRODUCTION)",
      ),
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
      `409 rather than a 400: the board is real, it simply has not been opted in. ` +
      `${SECTION_LOCK_NOTE}`,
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
        'Payload failed the section schema, boardIndex out of range, a project-level ' +
          'section sent here, or a file reference names a document that is not this ' +
          "organization's (BOXBUILD_FILE_NOT_FOUND, with details.missing)",
      ),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Unknown section, or project not found'),
      409: errorResponse(
        'Board not selected for firmware, or requirements are submitted so the original ' +
          'spec is frozen (BOXBUILD_SECTION_FROZEN); save the vendor’s copy at the ' +
          'vendor-specs path instead. Or production has started (BOXBUILD_IN_PRODUCTION)',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  const sectionFileResponses = {
    200: jsonResponse('The saved section, after the edit', boxbuildSectionSchema),
    400: errorResponse(
      "Body failed validation, a path that is not one of the section's file slots or that " +
        'this payload cannot take (BOXBUILD_FILE_PATH_INVALID, with details.allowed for an ' +
        'unknown path), the merged payload failed the section schema, or a file is not this ' +
        "organization's (BOXBUILD_FILE_NOT_FOUND, with details.missing)",
    ),
    401: errorResponse('Not authenticated'),
    403: errorResponse('Not a member of the organization'),
    404: errorResponse(
      'Unknown section, project not found, or the section is not saved yet (BOXBUILD_SECTION_NOT_SAVED)',
    ),
    409: errorResponse(
      'Requirements are submitted (BOXBUILD_SECTION_FROZEN), production has started ' +
        '(BOXBUILD_IN_PRODUCTION), the stage is not one a sourcing project opened ' +
        '(BOXBUILD_SECTION_NOT_SOURCED), or the board is not selected for firmware',
    ),
    default: errorResponse('Unexpected error'),
  };

  registry.registerPath({
    method: 'post',
    path: `${BASE}/projects/{projectId}/sections/{section}/files`,
    tags: ['Box Build'],
    summary: 'Attach files to one file slot of a saved project-level section',
    description: SECTION_FILES_NOTE,
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({
        ...orgParam,
        projectId: z.string().uuid(),
        section: projectSectionParam,
      }),
      body: jsonBody(sectionFilesAttachSchema),
    },
    responses: sectionFileResponses,
  });

  registry.registerPath({
    method: 'post',
    path: `${BASE}/projects/{projectId}/sections/{section}/files/remove`,
    tags: ['Box Build'],
    summary: 'Remove a file from one file slot of a saved project-level section',
    description: SECTION_FILE_REMOVE_NOTE,
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({
        ...orgParam,
        projectId: z.string().uuid(),
        section: projectSectionParam,
      }),
      body: jsonBody(sectionFileRemoveSchema),
    },
    responses: sectionFileResponses,
  });

  registry.registerPath({
    method: 'post',
    path: `${BASE}/projects/{projectId}/boards/{boardIndex}/sections/{section}/files`,
    tags: ['Box Build'],
    summary: "Attach files to one file slot of a board's saved section",
    description: SECTION_FILES_NOTE,
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({
        ...orgParam,
        projectId: z.string().uuid(),
        boardIndex: boardIndexParam,
        section: boardSectionParam,
      }),
      body: jsonBody(sectionFilesAttachSchema),
    },
    responses: sectionFileResponses,
  });

  registry.registerPath({
    method: 'post',
    path: `${BASE}/projects/{projectId}/boards/{boardIndex}/sections/{section}/files/remove`,
    tags: ['Box Build'],
    summary: "Remove a file from one file slot of a board's saved section",
    description: SECTION_FILE_REMOVE_NOTE,
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({
        ...orgParam,
        projectId: z.string().uuid(),
        boardIndex: boardIndexParam,
        section: boardSectionParam,
      }),
      body: jsonBody(sectionFileRemoveSchema),
    },
    responses: sectionFileResponses,
  });

  registry.registerPath({
    method: 'patch',
    path: `${BASE}/projects/{projectId}/sections/{section}/vendor-specs`,
    tags: ['Box Build'],
    summary: "Answer a vendor's change request on a project-level section",
    description: `${SECTION_SCOPE_NOTE} ${VENDOR_SPEC_NOTE} ${BOM_SCOPE_NOTE}`,
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({
        ...orgParam,
        projectId: z.string().uuid(),
        section: projectSectionParam,
      }),
      body: jsonBody(vendorSpecSaveDocsSchema),
    },
    responses: {
      200: jsonResponse(
        "The vendor's copy, as saved",
        boxbuildVendorSpecSaveResultSchema,
      ),
      400: errorResponse(
        'Payload failed the section schema, a per-board section sent to this path, the vendor ' +
          'has not asked for changes on this section (BOXBUILD_VENDOR_NOT_ASKING), or a file ' +
          "reference names a document that is not this organization's (BOXBUILD_FILE_NOT_FOUND)",
      ),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Unknown section, project not found, or section not saved yet'),
      409: errorResponse(
        'Requirements not submitted yet (BOXBUILD_REQUIREMENTS_NOT_SUBMITTED), a quote is ' +
          'accepted (BOXBUILD_QUOTE_ACCEPTED_LOCKED), a PO/PI is in progress (PO_PI_ACTIVE), or ' +
          'the vendor has a forwarded quote and the caller is not an owner (BOXBUILD_FORWARD_LOCKED), ' +
          'or production has started (BOXBUILD_IN_PRODUCTION)',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: `${BASE}/projects/{projectId}/boards/{boardIndex}/sections/{section}/vendor-specs`,
    tags: ['Box Build'],
    summary: "Answer a vendor's change request on a board section",
    description: `${SECTION_SCOPE_NOTE} ${VENDOR_SPEC_NOTE} ${FIRMWARE_OPT_IN_NOTE}`,
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({
        ...orgParam,
        projectId: z.string().uuid(),
        boardIndex: boardIndexParam,
        section: boardSectionParam,
      }),
      body: jsonBody(vendorSpecSaveDocsSchema),
    },
    responses: {
      200: jsonResponse(
        "The vendor's copy, as saved",
        boxbuildVendorSpecSaveResultSchema,
      ),
      400: errorResponse(
        'Payload failed the section schema, boardIndex out of range, a project-level section ' +
          'sent here, the vendor has not asked for changes on this section ' +
          '(BOXBUILD_VENDOR_NOT_ASKING), or a file reference names a document that is not this ' +
          "organization's (BOXBUILD_FILE_NOT_FOUND)",
      ),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Unknown section, project not found, or section not saved yet'),
      409: errorResponse(
        'Board not selected for firmware, requirements not submitted yet ' +
          '(BOXBUILD_REQUIREMENTS_NOT_SUBMITTED), a quote is accepted ' +
          '(BOXBUILD_QUOTE_ACCEPTED_LOCKED), a PO/PI is in progress (PO_PI_ACTIVE), or the vendor ' +
          'has a forwarded quote and the caller is not an owner (BOXBUILD_FORWARD_LOCKED), or ' +
          'production has started (BOXBUILD_IN_PRODUCTION)',
      ),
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
      409: errorResponse(
        'Requirements have already been submitted, or production has started (BOXBUILD_IN_PRODUCTION)',
      ),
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
      'same list it could have shown before the button was pressed.\n\n' +
      'A SOURCING project owes only its opened stages; a section saved for any other stage is ' +
      'deleted in the same transaction, and a sourcing project with no stage is a 400 ' +
      'BOXBUILD_SOURCING_EMPTY. ' +
      'This is also what OPENS the RFQ: elecbits (the platform default vendor) is added as a ' +
      'recipient in the same transaction, so the project reaches its inbox with no further ' +
      'call — later than the other services, which seed it at project creation, because a ' +
      'box build project is a shell until its sections are filled. Sharing with additional ' +
      "vendors is the customer's own POST /customer/orgs/{orgId}/rfq/projects/{projectId}/recipients.\n\n" +
      'Also refused (409 BOXBUILD_QUERIES_OPEN) while any BLOCKING question Elecbits raised is ' +
      `still \`open\` — answer it at POST ${BASE}/projects/{projectId}/queries/{queryId}/answer. ` +
      '`error.details.open` lists them as `[{ id, title }]`. An answered question does not block.\n\n' +
      'Submitting also FREEZES the sections as the original spec: from here they can no longer be ' +
      "saved directly, and a change a vendor asks for is saved as that vendor's own copy instead.",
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
      409: errorResponse(
        'Requirements have already been submitted, production has started ' +
          '(BOXBUILD_IN_PRODUCTION), or a blocking question from Elecbits is still open ' +
          '(BOXBUILD_QUERIES_OPEN, with details.open = [{ id, title }])',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'put',
    path: `${BASE}/projects/{projectId}/engagement`,
    tags: ['Box Build'],
    summary: 'Choose sourcing or manufacturing',
    description:
      'Records how the customer runs this box build. MANUFACTURING owes every section and is ' +
      'priced across all eight categories. SOURCING owes only the stages opened with ' +
      'POST …/sourcing-sections; only those can be saved, are reviewed, and must be priced ' +
      'before a vendor can forward its quote. The RFQ, quote and PO/PI flow is otherwise the ' +
      'same. Choosing MANUFACTURING clears the sourcing stages. Open until submission.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ ...orgParam, projectId: z.string().uuid() }),
      body: jsonBody(engagementModeSchema),
    },
    responses: {
      200: jsonResponse('The updated project', boxbuildProjectSchema),
      400: errorResponse('Invalid engagementMode'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Box Build project not found'),
      409: errorResponse(
        'Requirements have already been submitted, or production has started (BOXBUILD_IN_PRODUCTION)',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${BASE}/projects/{projectId}/sourcing-sections`,
    tags: ['Box Build'],
    summary: 'Add a stage to a sourcing project',
    description:
      'Opens one more stage on a SOURCING project, appending it to `sourcingSections`. Adding ' +
      'a stage already open is a no-op that returns the project. There is no removal. ' +
      'Refused with 409 BOXBUILD_NOT_SOURCING on a manufacturing project, and once the ' +
      'requirements are submitted.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ ...orgParam, projectId: z.string().uuid() }),
      body: jsonBody(addSourcingSectionSchema),
    },
    responses: {
      200: jsonResponse('The updated project', boxbuildProjectSchema),
      400: errorResponse('Unknown section'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Box Build project not found'),
      409: errorResponse(
        'Not a sourcing project (BOXBUILD_NOT_SOURCING), requirements already submitted, or production has started',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  // Registered so the eight section payload shapes get their own component in the doc;
  // the save paths reference it from their request bodies above.
  registry.register('BoxBuildSectionKey', z.enum(BOXBUILD_SECTIONS));
};
