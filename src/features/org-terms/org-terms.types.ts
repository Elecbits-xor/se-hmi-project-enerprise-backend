import type { z } from 'zod';
import type { orgTermsListSchema, orgTermsSchema } from './org-terms.schema.js';

/**
 * Response types for the terms feature, inferred from the Zod schemas so a schema change fails to
 * compile in the DTO rather than drifting from what is documented.
 */
export type OrgTerms = z.infer<typeof orgTermsSchema>;
export type OrgTermsList = z.infer<typeof orgTermsListSchema>;
