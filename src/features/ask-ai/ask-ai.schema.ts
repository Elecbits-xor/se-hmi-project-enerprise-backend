import { z } from '../../shared/zod.js';

/**
 * Xoro, the Ask AI assistant, per project: the switch Elecbits flips on one project, and the list
 * of switched-on projects a signed-in user reaches, which is what decides where the widget renders.
 * Request and response schemas both, so the OpenAPI document is generated from what runs.
 */

// --- The switch (vendor tree, Elecbits only) --------------------------------

/** Turn Xoro on or off for one project. Strict, so a misspelt key is a 400 rather than a no-op. */
export const setProjectAskAiSchema = z
  .object({
    enabled: z.boolean(),
  })
  .strict()
  .openapi('SetProjectAskAi');

export type SetProjectAskAiInput = z.infer<typeof setProjectAskAiSchema>;

/** The project's switch after the request, whether or not it changed anything. */
export const projectAskAiSchema = z
  .object({
    projectId: z.string().uuid(),
    askAiEnabled: z.boolean(),
  })
  .openapi('ProjectAskAi');

// --- The caller's projects (neutral) ----------------------------------------

/** Ids only: the client needs to know where the widget may render, and nothing else. */
export const askAiProjectListSchema = z
  .object({
    projectIds: z.array(z.string().uuid()),
  })
  .openapi('AskAiProjectList');
