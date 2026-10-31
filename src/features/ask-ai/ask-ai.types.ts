import type { z } from 'zod';
import type { askAiProjectListSchema, projectAskAiSchema } from './ask-ai.schema.js';

/**
 * Xoro response types — inferred from the Zod schemas, so the type, the runtime shape and the
 * OpenAPI document share one definition.
 */
export type ProjectAskAi = z.infer<typeof projectAskAiSchema>;
export type AskAiProjectList = z.infer<typeof askAiProjectListSchema>;
