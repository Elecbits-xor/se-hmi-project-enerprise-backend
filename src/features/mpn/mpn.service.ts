import { toLookupResponse } from './mpn.dto.js';
import type { MpnRepository } from './mpn.repository.js';
import type { MpnLookupResponse } from './mpn.types.js';

/**
 * MPN lookup business logic. Factory function + DI. Normalizes the request set
 * (lowercase + dedupe) before hitting the catalog, then maps rows back onto the
 * original MPNs via the DTO.
 */
export const createMpnService = (deps: { repo: MpnRepository }) => {
  const { repo } = deps;

  const lookup = async (mpns: string[]): Promise<MpnLookupResponse> => {
    // Query one row per distinct MPN; the DTO fans results back to every input.
    const lowered = [...new Set(mpns.map((m) => m.trim().toLowerCase()))];
    const rows = await repo.findByLowerMpns(lowered);
    return toLookupResponse(mpns, rows);
  };

  return { lookup };
};

export type MpnService = ReturnType<typeof createMpnService>;
