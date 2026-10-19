import type { z } from 'zod';
import type {
  putawaySuggestionsSchema,
  setStorageRulesResultSchema,
  storageLocationRuleSchema,
  storageRulesListSchema,
  storageRulesPreviewSchema,
} from './storage-rules.schema.js';

/**
 * Storage category rule types — inferred from the Zod schemas so the type, the runtime shape
 * and the OpenAPI document share one definition.
 */
export type StorageLocationRule = z.infer<typeof storageLocationRuleSchema>;
export type StorageRulesList = z.infer<typeof storageRulesListSchema>;
export type SetStorageRulesResult = z.infer<typeof setStorageRulesResultSchema>;
export type StorageRulesPreview = z.infer<typeof storageRulesPreviewSchema>;
export type PutawaySuggestions = z.infer<typeof putawaySuggestionsSchema>;
