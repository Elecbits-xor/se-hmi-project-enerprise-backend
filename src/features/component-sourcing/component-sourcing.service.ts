import { randomUUID } from 'node:crypto';
import type { CreateProjectInput } from './component-sourcing.schema.js';
import type { Project } from './component-sourcing.types.js';

/**
 * Component-sourcing business logic.
 *
 * Factory function (functions + DI, no classes). No dependencies yet — this is a
 * placeholder that returns a constructed project without persisting it. When a
 * `projects` table lands, inject a repository here and write through it.
 */
export const createComponentSourcingService = () => {
  /** Create a project for the caller's org. */
  const createProject = (
    input: CreateProjectInput,
    ctx: { orgId: string; userId: string },
  ): Project => ({
    id: randomUUID(),
    name: input.name,
    orgId: ctx.orgId,
    createdBy: ctx.userId,
    createdAt: new Date().toISOString(),
  });

  return { createProject };
};

export type ComponentSourcingService = ReturnType<typeof createComponentSourcingService>;
