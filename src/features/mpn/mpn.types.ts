import type { z } from 'zod';
import type { mpnLookupResponseSchema, mpnLookupResultSchema } from './mpn.schema.js';

/** MPN lookup response types — inferred from the Zod schemas (single source). */
export type MpnLookupResult = z.infer<typeof mpnLookupResultSchema>;
export type MpnLookupResponse = z.infer<typeof mpnLookupResponseSchema>;
