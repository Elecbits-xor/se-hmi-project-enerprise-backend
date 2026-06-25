# XOR for Enterprise — Backend

Multi-tenant B2B platform for the electronics manufacturing lifecycle. Customers create
manufacturing projects, share them with vendors, collect quotations, and turn them into
purchase orders — while a central platform team (XOR) oversees everything. See
[`docs/`](./docs) for the full product, system, and schema design.

This repository is the **backend base**: identity & tenancy, a dynamic permission system,
customer↔vendor relationships, and audit — built so feature modules slot on top without
changing the foundation.

---

## Stack

| Concern | Choice |
|---|---|
| Language | TypeScript (ESM, Node 22) |
| HTTP | Express |
| Database | PostgreSQL (AWS RDS) |
| Data access | Drizzle ORM, behind a swappable `DbClient` wrapper |
| Driver | `pg` (connection pool) |
| Migrations | Hand-written raw SQL + a small ORM-agnostic runner |
| Logging | pino (JSON in prod, pretty in dev) + pino-http |
| Container | Multi-stage Dockerfile (non-root, RDS CA bundle baked in) |

---

## Project structure

```
.
├── docs/                       # product / system / schema design docs
├── migrations/
│   └── 0001_init.sql           # base schema (source of truth, raw SQL)
├── src/
│   ├── config/
│   │   ├── env.ts              # validated env access (DB URL, SSL, log level)
│   │   └── logger.ts           # pino logger
│   ├── db/
│   │   ├── client.ts           # DbClient interface + Drizzle impl  ← the swappable seam
│   │   ├── index.ts            # the singleton `db`
│   │   ├── migrator.ts         # ORM-agnostic migration runner (raw pg)
│   │   └── schema/             # typed Drizzle tables (mirror the SQL)
│   │       ├── enums.ts
│   │       ├── identity.ts     # organizations, users, memberships
│   │       ├── permissions.ts  # modules, module_actions, role_permissions, overrides
│   │       ├── relationships.ts# org_relationships, invite_links, audit_log
│   │       └── index.ts
│   ├── middleware/
│   │   ├── dbConnection.ts     # attaches req.db
│   │   └── requestLogger.ts    # per-request logging + request id
│   ├── scripts/
│   │   ├── migrate.ts          # CLI: apply migrations
│   │   └── trial.ts            # CLI: RDS connectivity check
│   ├── types/
│   │   └── express.d.ts        # req.db typing
│   ├── app.ts                  # builds the Express app (no listen)
│   └── server.ts               # entry point: connect DB, then listen
├── Dockerfile
└── tsconfig.json
```

---

## Getting started

### 1. Install

```bash
npm install
```

### 2. Configure

```bash
cp .env.example .env
```

Fill in the database values. For RDS with verified TLS, download the CA bundle once:

```bash
mkdir -p certs
curl -o certs/global-bundle.pem \
  https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem
```

| Var | Purpose |
|---|---|
| `DATABASE_URL` | Full Postgres URL (takes precedence if set) |
| `PGHOST` / `PGPORT` / `PGDATABASE` / `PGUSER` / `PGPASSWORD` | Discrete connection parts |
| `PGSSL` | `true` to enable TLS (RDS requires it) |
| `PGSSL_CA` | Path to the CA bundle for verified TLS, e.g. `./certs/global-bundle.pem` |
| `PORT` | HTTP port (default `3000`) |
| `LOG_LEVEL` | pino level (default `info` in prod, `debug` in dev) |
| `NODE_ENV` | `development` \| `production` |

> Paths like `PGSSL_CA` resolve relative to the working directory — run npm scripts from
> the project root.

### 3. Run migrations

```bash
npm run db:migrate
```

### 4. Verify the connection (optional)

```bash
npm run db:trial
```

### 5. Start the API

```bash
npm run dev      # watch mode
# or
npm run build && npm start
```

On boot the server connects to the database **first** and fails fast if it can't, so a
healthy start logs `database connected` before `API listening`. Probe it:

```bash
curl localhost:3000/health      # {"status":"ok","db":true}
```

---

## Scripts

| Script | Does |
|---|---|
| `npm run dev` | Start with hot reload (tsx watch) |
| `npm run build` | Compile TypeScript to `dist/` |
| `npm start` | Run the compiled server |
| `npm run typecheck` | Type-check without emitting |
| `npm run db:migrate` | Apply pending SQL migrations |
| `npm run db:trial` | RDS connectivity check through the wrapper |

---

## The database wrapper

Everything above the data layer depends on the `DbClient` **interface**
(`src/db/client.ts`), never on Drizzle or `pg` directly:

```ts
interface DbClient {
  orm: NodePgDatabase<Schema>;                         // typed query builder
  query<T>(text: string, params?: unknown[]): Promise<T[]>;  // raw SQL escape hatch
  transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T>;
  healthcheck(): Promise<boolean>;
  close(): Promise<void>;
}
```

`createDbClient()` is the single place the engine is chosen. To swap ORMs later, implement
`DbClient` again and change that factory — nothing else in the codebase moves.

**Migrations stay ORM-free on purpose:** `migrations/*.sql` is the schema's source of
truth, run by a plain-`pg` runner. The Drizzle files under `src/db/schema/` are a typed
*view* of that SQL; if they ever disagree, the SQL wins.

---

## Migrations

- Each migration is a numbered `*.sql` file in `migrations/`.
- The runner applies pending files in filename order, each in a transaction, and records
  them in a `schema_migrations` table so they never re-run.
- To add one: create `migrations/0002_<name>.sql` and run `npm run db:migrate`.

---

## Docker

```bash
docker build -t xor-enterprise:dev .

# run the API
docker run --rm -p 3000:3000 --env-file .env xor-enterprise:dev

# run migrations as a one-off
docker run --rm --env-file .env xor-enterprise:dev node dist/scripts/migrate.js
```

The image is multi-stage (build → slim runtime), runs as the non-root `node` user, has a
`/health` HEALTHCHECK, and bakes in the RDS CA bundle.

---

## Notes

- **RDS networking:** for local development the database must be reachable from your
  machine — either the instance is publicly accessible with your IP allowed on `5432`, or
  you tunnel through a bastion in the VPC. In production (ECS Fargate inside the VPC) the
  task reaches the private endpoint directly.
- **Logging:** import `logger` from `src/config/logger.ts` for app logs, or use `req.log`
  inside request handlers to carry the request id automatically. Tokens and passwords are
  redacted.
```
