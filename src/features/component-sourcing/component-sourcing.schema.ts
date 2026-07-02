import { z } from '../../shared/zod.js';

/** Request + response schemas for component-sourcing routes (Zod). */
export const createProjectSchema = z.object({
  name: z.string().trim().min(1).max(200),
});

export type CreateProjectInput = z.infer<typeof createProjectSchema>;

export const projectSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string(),
    orgId: z.string().uuid(),
    createdBy: z.string().uuid(),
    createdAt: z.string().datetime(),
  })
  .openapi('Project');
