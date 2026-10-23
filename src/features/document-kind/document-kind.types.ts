import type { z } from 'zod';
import type {
  documentKindListSchema,
  documentKindSchema,
} from './document-kind.schema.js';

/**
 * Document kind domain types — inferred from the Zod schemas, so the type, the runtime shape and
 * the OpenAPI document share one definition.
 */
export type DocumentKind = z.infer<typeof documentKindSchema>;
export type DocumentKindList = z.infer<typeof documentKindListSchema>;
