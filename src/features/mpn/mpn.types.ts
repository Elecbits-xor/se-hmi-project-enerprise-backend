import type { z } from 'zod';
import type {
  mpnCandidateEvidenceSchema,
  mpnCandidateSchema,
  mpnLookupResponseSchema,
  mpnLookupResultSchema,
} from './mpn.schema.js';

/** MPN lookup response types — inferred from the Zod schemas (single source). */
export type MpnCandidateEvidence = z.infer<typeof mpnCandidateEvidenceSchema>;
export type MpnCandidate = z.infer<typeof mpnCandidateSchema>;
export type MpnLookupResult = z.infer<typeof mpnLookupResultSchema>;
export type MpnLookupResponse = z.infer<typeof mpnLookupResponseSchema>;
