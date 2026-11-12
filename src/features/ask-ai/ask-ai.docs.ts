import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  askAiProjectListSchema,
  projectAskAiSchema,
  setProjectAskAiSchema,
} from './ask-ai.schema.js';

const tags = ['Ask AI (Xoro)'];
const security = [{ bearerAuth: [] }];

const GATES_THE_UI_ONLY =
  'The switch gates the widget only: the chat itself is a separate service that does not read it.';

/** OpenAPI registration for Xoro per project: Elecbits' switch and the signed-in user's list. */
export const registerAskAiDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'put',
    path: '/vendor/orgs/{orgId}/projects/{projectId}/ask-ai',
    tags,
    summary: 'Turn Xoro, the AI assistant, on or off for a project (Elecbits only)',
    description:
      'Xoro is off on every project until Elecbits turns it on. Only the Elecbits org may call ' +
      'this (any other org is a 403 ASK_AI_FORBIDDEN, whatever its keys), and only on a project ' +
      'it owns or one shared with it through an RFQ (anything else is a 404 PROJECT_NOT_FOUND). ' +
      'Needs `ask-ai:manage`, which owners hold and can delegate.\n\n' +
      'Idempotent: setting the value the project already holds answers 200 and records nothing. ' +
      'A change is written with an audit event in the same transaction.\n\n' +
      GATES_THE_UI_ONLY,
    security,
    request: {
      params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
      body: jsonBody(setProjectAskAiSchema),
    },
    responses: {
      200: jsonResponse("The project's switch after the request", projectAskAiSchema),
      400: errorResponse('Invalid organization or project id, or an invalid body'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse(
        'Not a member of the org, no `ask-ai:manage`, or the org is not Elecbits ' +
          '(ASK_AI_FORBIDDEN)',
      ),
      404: errorResponse(
        'Project not found, or neither owned by nor shared with the org (PROJECT_NOT_FOUND)',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/me/ask-ai/projects',
    tags,
    summary: 'List the projects the signed-in user may use Xoro on',
    description:
      'Ids of the projects with Xoro on that the caller reaches through any of their ' +
      'memberships, on any face: the project belongs to one of their orgs, or was shared with ' +
      'one of their orgs through an RFQ. Nothing else is returned. Portal-neutral, because ' +
      'every portal renders the widget.\n\n' +
      GATES_THE_UI_ONLY,
    security,
    responses: {
      200: jsonResponse('Ids of the projects with Xoro on', askAiProjectListSchema),
      401: errorResponse('Missing, invalid, or expired token'),
      default: errorResponse('Unexpected error'),
    },
  });
};
