import type { z } from 'zod';
import type { mpnLookupResponseSchema, mpnMatchSchema } from './mpn.schema.js';

/** MPN lookup response types — inferred from the Zod schemas (single source). */
export type MpnMatch = z.infer<typeof mpnMatchSchema>;
export type MpnLookupResponse = z.infer<typeof mpnLookupResponseSchema>;
