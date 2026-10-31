import type { AskAiProjectRow } from './ask-ai.repository.js';
import type { AskAiProjectList, ProjectAskAi } from './ask-ai.types.js';

/**
 * Row -> response mappers for Xoro. Pure, no I/O, so the service stays rules + orchestration. The
 * return types are the Zod-inferred DTOs, which is what makes a schema change fail to compile here
 * until the mapper follows it.
 */
export const toProjectAskAi = (
  row: Pick<AskAiProjectRow, 'id' | 'askAiEnabled'>,
): ProjectAskAi => ({
  projectId: row.id,
  askAiEnabled: row.askAiEnabled,
});

export const toAskAiProjectList = (projectIds: readonly string[]): AskAiProjectList => ({
  projectIds: [...projectIds],
});
