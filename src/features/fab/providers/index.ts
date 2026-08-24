import type { FabQuoteProvider } from './fab-provider.types.js';
import { jlcpcbProvider } from './jlcpcb/jlcpcb.provider.js';

/**
 * Every API quote provider the fab flow fans out to. Adding NextPCB / PCBWay is one import
 * plus one entry here — the quote service iterates this list and stays provider-agnostic.
 * Order is irrelevant: providers are called concurrently and each yields its own offer /
 * attempt row.
 */
export const fabQuoteProviders: readonly FabQuoteProvider[] = [jlcpcbProvider];

export type { FabProviderResult, FabQuoteProvider } from './fab-provider.types.js';
