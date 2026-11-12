import { config as loadEnvFile } from 'dotenv';
import { readFileSync } from 'node:fs';

/*
 * `.env.local` first, then `.env`, and neither overwrites a variable that is already set.
 *
 * dotenv leaves an existing `process.env` entry alone, so loading in this order gives the
 * precedence a developer expects without any override flag:
 *
 *   real environment  >  .env.local  >  .env
 *
 * The real environment winning is what keeps this safe in production: ECS injects its config
 * as actual variables, no `.env.local` is deployed, and a missing file is a no-op here.
 *
 * `.env` stays the shared baseline — the RDS instance, the API keys every environment uses —
 * and `.env.local` is this machine's deviation from it, which in practice means pointing
 * `DATABASE_URL` at the local Postgres container so a branch's migrations are never applied to
 * the shared database (README §2b). It is gitignored, so it cannot be committed by accident.
 *
 * Both paths resolve against the working directory, so npm scripts must run from the project
 * root — the same constraint `PGSSL_CA` already has.
 */
loadEnvFile({ path: '.env.local', quiet: true });
loadEnvFile({ path: '.env', quiet: true });

/**
 * Centralised, validated access to environment variables.
 * Everything that reads from `process.env` should go through here so the rest
 * of the codebase stays free of stringly-typed env lookups.
 */
function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined || value === '') {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function bool(name: string, fallback = false): boolean {
  const value = process.env[name];
  if (value === undefined) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

/** Parse a comma-separated env var into a trimmed, non-empty list. */
function list(name: string): string[] {
  return (process.env[name] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Parse a numeric env var, falling back when unset/empty; throws on garbage. */
function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n)) {
    throw new Error(`Environment variable ${name} must be an integer, got "${raw}"`);
  }
  return n;
}

const nodeEnv = process.env.NODE_ENV ?? 'development';
const isProduction = nodeEnv === 'production';

/**
 * Express `trust proxy` setting. Behind an AWS ALB the real client IP is in
 * `X-Forwarded-For`; we must tell Express how many proxy hops to trust so
 * `req.ip` (and therefore rate-limiting) is correct and not spoofable.
 *  - TRUST_PROXY=1            -> trust one hop (a single ALB). Default in prod.
 *  - TRUST_PROXY=2            -> trust two hops (ALB -> internal proxy/Nginx).
 *  - TRUST_PROXY=true/false   -> trust all / none.
 *  - unset                    -> 1 in production, false in development.
 */
function resolveTrustProxy(): boolean | number {
  const raw = process.env.TRUST_PROXY;
  if (raw === undefined || raw === '') return isProduction ? 1 : false;
  if (raw.toLowerCase() === 'true') return true;
  if (raw.toLowerCase() === 'false') return false;
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    throw new Error(`TRUST_PROXY must be a number or true/false, got "${raw}"`);
  }
  return n;
}

/**
 * Build a Postgres connection string. Prefer DATABASE_URL; otherwise assemble
 * one from the discrete PG* parts so RDS credentials can come from Secrets
 * Manager / SSM as individual values.
 */
function resolveDatabaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;

  const host = required('PGHOST');
  const port = required('PGPORT');
  const database = required('PGDATABASE');
  const user = required('PGUSER');
  const password = required('PGPASSWORD');

  return `postgres://${encodeURIComponent(user)}:${encodeURIComponent(
    password,
  )}@${host}:${port}/${database}`;
}

/**
 * Build the `pg` SSL option. RDS requires TLS.
 *  - PGSSL=false            -> no SSL (local dev against a non-TLS Postgres).
 *  - PGSSL_CA set           -> verify against the RDS global CA bundle (correct).
 *  - PGSSL=true, no CA      -> encrypt but skip cert verification (quick trial only).
 *
 * Download the bundle once:
 *   curl -o certs/global-bundle.pem https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem
 */
type SslConfig = false | { rejectUnauthorized: boolean; ca?: string };

function resolveSsl(): SslConfig {
  if (!bool('PGSSL', false)) return false;

  const caPath = process.env.PGSSL_CA;
  if (caPath) {
    return { rejectUnauthorized: true, ca: readFileSync(caPath, 'utf8') };
  }
  return { rejectUnauthorized: false };
}

export const env = {
  nodeEnv,
  isProduction,
  port: Number(process.env.PORT ?? 3000),
  databaseUrl: resolveDatabaseUrl(),
  // SSL/TLS connection config for PostgreSQL (e.g. AWS RDS).
  ssl: resolveSsl(),
  // Pino level. Default: quieter in prod, chatty in dev.
  logLevel: process.env.LOG_LEVEL ?? (isProduction ? 'info' : 'debug'),

  // --- HTTP hardening -------------------------------------------------------
  // Number of proxy hops to trust (ALB).
  trustProxy: resolveTrustProxy(),
  // Max JSON request body. Keeps a malicious client from exhausting memory.
  bodyLimit: process.env.BODY_LIMIT ?? '100kb',
  // Max JSON body on the box build costing-sheet create and save only (parsed after
  // authentication): a sheet is saved whole, and a full costed BOM with its notes is ~200 KB.
  costingBodyLimit: process.env.COSTING_BODY_LIMIT ?? '2mb',
  // Max JSON body on the assembly SOP save only (after auth): a whole SOP, photos inline.
  assemblySopBodyLimit: process.env.ASSEMBLY_SOP_BODY_LIMIT ?? '3mb',
  // Allowed CORS origins (comma-separated). Empty => no cross-origin in prod,
  // reflect-any in development. Never use a wildcard with credentials.
  corsOrigins: list('CORS_ORIGIN'),

  // --- AWS Cognito (authentication) -----------------------------------------
  // Cognito owns identity/passwords; our DB owns memberships/permissions.
  // clientSecret is only set for a confidential app client (then SECRET_HASH is
  // required on every call) — leave unset for a public client.
  cognito: {
    region: required('COGNITO_REGION'),
    userPoolId: required('COGNITO_USER_POOL_ID'),
    clientId: required('COGNITO_CLIENT_ID'),
    clientSecret: process.env.COGNITO_CLIENT_SECRET || undefined,
  },

  // --- App / invitations ----------------------------------------------------
  // Frontend base URL used to build invitation links: `${appUrl}/invite?token=`.
  appUrl: required('APP_URL'),
  // How long an invitation stays valid.
  inviteExpiryDays: int('INVITE_EXPIRY_DAYS', 7),

  // --- Email (AWS SES) ------------------------------------------------------
  // fromAddress must be a verified SES identity. When unset, email is not sent —
  // sendEmail logs the message instead (handy in dev / before SES is configured).
  email: {
    fromAddress: process.env.SES_FROM_EMAIL || undefined,
    region: process.env.SES_REGION ?? required('COGNITO_REGION'),
  },

  // --- Notifications (AWS SQS, docs/42) -------------------------------------
  // eventsQueueUrl is where the API's notify() sends domain events; the processor
  // Lambda consumes it. When unset, events are logged instead of sent, so dev and
  // tests run without AWS. emailQueueUrl is set only on the processor Lambda,
  // which queues the email jobs the email Lambda sends.
  notifications: {
    eventsQueueUrl: process.env.NOTIF_EVENTS_QUEUE_URL || undefined,
    emailQueueUrl: process.env.NOTIF_EMAIL_QUEUE_URL || undefined,
    sqsRegion: process.env.SQS_REGION ?? required('COGNITO_REGION'),
  },

  // --- File uploads (AWS S3) ------------------------------------------------
  // bucket is optional so the app boots without it; upload endpoints return a
  // clear error until S3_BUCKET is set.
  s3: {
    bucket: process.env.S3_BUCKET || undefined,
    region: process.env.S3_REGION ?? required('COGNITO_REGION'),
  },

  // --- AWS Bedrock (AI) -----------------------------------------------------
  // Used to extract structured data from uploads (e.g. BOM parsing). Optional —
  // AI-backed features return a clear error until modelId + apiKey are set. The
  // region must match the model's inference profile (an APAC region for apac.*).
  bedrock: {
    modelId: process.env.BEDROCK_MODEL_ID || undefined,
    // Embedding model for HSN tariff classification. MUST stay the model the
    // `hsn` corpus was seeded with — query and document vectors from different
    // models silently produce meaningless similarities.
    embeddingModelId: process.env.BEDROCK_EMBEDDING_MODEL_ID || undefined,
    apiKey: process.env.BEDROCK_API_KEY || undefined,
    region: process.env.BEDROCK_REGION ?? required('COGNITO_REGION'),
  },

  // --- Components catalog DB (external, read-only) --------------------------
  // A SEPARATE Postgres (the jlcparts dataset, ~7M rows, on EC2) queried for MPN
  // lookups. Not this app's RDS and not managed by our migrations, so it's reached
  // through its own read-only pool (src/db/componentsClient.ts), never Drizzle.
  // Optional — the MPN lookup endpoint returns a clear error until PG_ENABLED=true.
  componentsDb: {
    enabled: bool('PG_ENABLED', false),
    host: process.env.PG_HOST || undefined,
    port: int('PG_PORT', 5432),
    user: process.env.PG_USER || undefined,
    password: process.env.PG_PASSWORD || undefined,
    database: process.env.PG_DATABASE || undefined,
    schema: process.env.PG_SCHEMA ?? 'jlcparts',
    table: process.env.PG_TABLE ?? 'components',
  },

  // --- Distributor APIs (Mouser / DigiKey) ----------------------------------
  mouser: {
    apiKey: process.env.MOUSER_API_KEY || undefined,
  },
  digikey: {
    clientId: process.env.DIGIKEY_CLIENT_ID || undefined,
    clientSecret: process.env.DIGIKEY_CLIENT_SECRET || undefined,
    baseUrl: process.env.DIGIKEY_BASE_URL ?? 'https://api.digikey.com',
  },

  // --- JLCPCB Open API (bare-board fabrication quotes) -----------------------
  // Signs each request with HMAC-SHA256 (see fab/vendors/jlcpcb/signature.ts).
  // Optional, like the distributor keys above: without them a fab project is still
  // created, and its quote records `credentials_missing` instead of a price. That
  // keeps a dev environment usable and means a credential problem degrades the
  // quote rather than the whole endpoint.
  jlcpcb: {
    appId: process.env.JLCPCB_APP_ID || undefined,
    accessKey: process.env.JLCPCB_ACCESS_KEY || undefined,
    secretKey: process.env.JLCPCB_SECRET_KEY || undefined,
    baseUrl: process.env.JLCPCB_BASE_URL ?? 'https://open.jlcpcb.com',
  },

  // --- Gerber parser (external) ---------------------------------------------
  // The service that opens an uploaded Gerber archive and returns the board spec,
  // stack-up, DFM report and preview links stored on `gerber_files.extracted_gerber`.
  // Deliberately NOT defaulted — a deployment URL doesn't belong in the repo, and a
  // baked-in host would have every environment (including a fresh clone and CI) quietly
  // POSTing customer archives to it. Optional: with no URL the upload handler skips the
  // call and stores the archive unparsed. Only the host is config; the path and request
  // tuning live with the client (src/features/gerber/gerber.parser.ts).
  gerberParser: {
    baseUrl: process.env.GERBER_PARSER_URL || undefined,
  },

  // --- Elecbits seed (npm run db:seed-elecbits) ------------------------------
  // The login for the default-vendor admin the seed creates in Cognito + attaches to the
  // elecbits vendor face. Seed-only, so optional here; the script fails fast if unset.
  elecbitsSeed: {
    adminEmail: process.env.ELECBITS_ADMIN_EMAIL || undefined,
    adminPassword: process.env.ELECBITS_ADMIN_PASSWORD || undefined,
  },

  // --- Vendor seeds (npm run db:seed-jlcpcb / -mouser / -digikey / -ghp) ------
  // The admin login each seed creates in Cognito and makes owner of that org's customer and
  // vendor faces. Seed-only, so optional here; each script fails fast if its pair is unset.
  jlcpcbSeed: {
    adminEmail: process.env.JLCPCB_ADMIN_EMAIL || undefined,
    adminPassword: process.env.JLCPCB_ADMIN_PASSWORD || undefined,
  },
  mouserSeed: {
    adminEmail: process.env.MOUSER_ADMIN_EMAIL || undefined,
    adminPassword: process.env.MOUSER_ADMIN_PASSWORD || undefined,
  },
  digikeySeed: {
    adminEmail: process.env.DIGIKEY_ADMIN_EMAIL || undefined,
    adminPassword: process.env.DIGIKEY_ADMIN_PASSWORD || undefined,
  },
  // GHP is elecbits' assembly factory, not a distributor, but is seeded the same way.
  ghpSeed: {
    adminEmail: process.env.GHP_ADMIN_EMAIL || undefined,
    adminPassword: process.env.GHP_ADMIN_PASSWORD || undefined,
  },

  // --- Platform bootstrap ----------------------------------------------------
  // Shared secret that gates the out-of-band platform-signup route (POST
  // /platform/bootstrap, deliberately NOT in the public docs). Sent as the
  // `X-Bootstrap-Token` header. When UNSET the route is disabled entirely (403), so it
  // can never be left open by omission.
  platform: {
    bootstrapSecret: process.env.PLATFORM_BOOTSTRAP_SECRET || undefined,
  },

  // --- Tavily web search (MPN lookup + discovery) ----------------------------
  // One key, two consumers behind POST /api/v1/mpn/lookup:
  //   - mpn.tavily.ts: for MPNs absent from the components catalog, confirms
  //     existence via a search scoped to trusted distributor / manufacturer /
  //     Octopart domains (deterministic exact-MPN match, no LLM).
  //   - mpn.discovery.service.ts: for items with a description but no mpn,
  //     mines candidate part numbers from the same scoped search.
  // Optional — without it, catalog misses simply stay match:false and
  // description-only items return no candidates. Only the key is config;
  // request tuning (timeout, result cap, concurrency) lives with the
  // client/service that owns it (src/shared/tavily.ts and the two files above).
  tavily: {
    apiKey: process.env.TAVILY_API_KEY || undefined,
  },

  // --- FX rates (nightly USD -> INR refresh) ---------------------------------
  // Only the nightly worker calls this; everything else reads the stored rate. The default is
  // Frankfurter, which republishes the European Central Bank's daily reference rates and needs
  // no key, so a deployment that configures nothing still gets real rates instead of the
  // committed seed. Public, non-sensitive host, hence a default (contrast gerberParser).
  // Request tuning lives with the client that owns it (features/fx/fx.provider.ts).
  fx: {
    baseUrl: process.env.FX_API_BASE_URL ?? 'https://api.frankfurter.app',
  },

  // --- Razorpay payments
  // Powers checkout/verify/webhook for POST …/checkout. Optional — checkout 503s when
  // unconfigured. The webhook secret verifies inbound webhook signatures (the raw body
  // is HMAC-SHA256'd against it). Only keys are config; request tuning lives with the
  // provider/service that owns it.
  razorpay: {
    keyId: process.env.RAZORPAY_KEY_ID || undefined,
    keySecret: process.env.RAZORPAY_KEY_SECRET || undefined,
    webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || undefined,
  },

  // --- PDF rendering (headless Chromium) -------------------------------------
  // We ship `puppeteer-core`, which bundles NO browser, so the executable has to be named.
  // The Dockerfile installs Debian's `chromium` at the path below; a developer on Windows or
  // macOS points this at their own Chrome. Optional, like razorpay: a deployment that sets
  // nothing still boots, and only the PDF routes 503 — a missing browser must not stop the
  // server starting.
  //
  // `shell: false` under the unprivileged `node` user needs Chrome's sandbox disabled, which is
  // safe only because the only HTML we ever render is our own templates, never user-supplied
  // markup. If that ever stops being true, this needs a real sandbox instead of a flag.
  pdf: {
    chromiumPath: process.env.CHROMIUM_PATH || undefined,
    // A render that hangs must not hold a request open for ever; a PO is a page or two.
    timeoutMs: int('PDF_RENDER_TIMEOUT_MS', 30_000),
  },
} as const;

export type Env = typeof env;
