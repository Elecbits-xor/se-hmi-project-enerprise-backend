import { z } from 'zod';

/** Request validation for component-sourcing routes (Zod). */
export const createProjectSchema = z.object({
  name: z.string().trim().min(1).max(200),
});

export type CreateProjectInput = z.infer<typeof createProjectSchema>;
