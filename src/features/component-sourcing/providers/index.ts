import { createDigikeyProvider } from './digikey.js';
import { createMouserProvider } from './mouser.js';
import type { Provider } from './types.js';

/**
 * All distributor providers in PREFERENCE ORDER. The first one that carries an
 * MPN owns the catalog description (DigiKey is richest, then Mouser); every
 * configured provider still contributes its own pricing offer. Adding Arrow/LCSC
 * later is a one-line change here plus the new provider file.
 */
const ALL_PROVIDERS: readonly Provider[] = [
  createDigikeyProvider(),
  createMouserProvider(),
];

/**
 * The providers that actually have credentials set, in preference order. A
 * provider with no key is skipped so the app runs on whatever is configured
 * (e.g. Mouser-only in dev). Returns empty if none are configured — the caller
 * treats that as "no source" rather than crashing.
 */
export const getConfiguredProviders = (): Provider[] =>
  ALL_PROVIDERS.filter((p) => p.isConfigured());

export type { Provider, ProviderResult } from './types.js';
