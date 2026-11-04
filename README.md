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

| Concern     | Choice                                                       |
| ----------- | ------------------------------------------------------------ |
| Language    | TypeScript (ESM, Node 22)                                    |
| HTTP        | Express                                                      |
| Database    | PostgreSQL (AWS RDS)                                         |
| Data access | Drizzle ORM, behind a swappable `DbClient` wrapper           |
| Driver      | `pg` (connection pool)                                       |
| Migrations  | Drizzle Kit — SQL generated from the schema                  |
| Auth        | AWS Cognito (tokens) + per-org role membership               |
| Validation  | Zod (also the source for the API docs)                       |
| API docs    | OpenAPI generated from Zod, served via Swagger UI at `/docs` |
| Logging     | pino (JSON in prod, pretty in dev) + pino-http               |
| Container   | Multi-stage Dockerfile (non-root, RDS CA bundle baked in)    |

---

## Project structure

```
.
├── docs/                       # product / system / schema design docs
├── migrations/                 # Drizzle-generated SQL + meta journal
│   ├── 0000_init.sql
│   └── meta/
├── src/
│   ├── config/
│   │   ├── env.ts              # validated env access (DB URL, SSL, log level)
│   │   └── logger.ts           # pino logger
│   ├── db/
│   │   ├── client.ts           # DbClient interface + Drizzle impl  ← the swappable seam
│   │   ├── index.ts            # the singleton `db`
│   │   └── schema/             # typed Drizzle tables (source of truth)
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

| Var                                                          | Purpose                                                                  |
| ------------------------------------------------------------ | ------------------------------------------------------------------------ |
| `DATABASE_URL`                                               | Full Postgres URL (takes precedence if set)                              |
| `PGHOST` / `PGPORT` / `PGDATABASE` / `PGUSER` / `PGPASSWORD` | Discrete connection parts                                                |
| `PGSSL`                                                      | `true` to enable TLS (RDS requires it)                                   |
| `PGSSL_CA`                                                   | Path to the CA bundle for verified TLS, e.g. `./certs/global-bundle.pem` |
| `PORT`                                                       | HTTP port (default `3000`)                                               |
| `LOG_LEVEL`                                                  | pino level (default `info` in prod, `debug` in dev)                      |
| `NODE_ENV`                                                   | `development` \| `production`                                            |

> Paths like `PGSSL_CA` resolve relative to the working directory — run npm scripts from
> the project root.

> **Leave `.env` pointing at the shared instance.** Your own overrides go in `.env.local`,
> which step 3 creates — that is how you get a local database without editing a file everyone
> shares.

### 3. Start the local database

**Everyone works against a local Postgres, not the shared one.** `.env` points at the shared
RDS instance; applying a branch's migrations there is the trap in CLAUDE.md §4 — if the branch
is later dropped, the row recorded for it hides every migration generated before it. Two
people on two branches is all it takes.

#### a. Create `.env.local`

```bash
cat > .env.local <<'EOF'
DATABASE_URL=postgres://postgres:postgres@localhost:5433/xor_dev
PGSSL=false
EOF
```

That is the whole file. `.env.local` is loaded **before** `.env`, and dotenv never overwrites a
variable that is already set, so the precedence is:

```
real environment  >  .env.local  >  .env
```

Anything `.env.local` does not set falls through to `.env`, so the AWS, Cognito and distributor
credentials are not duplicated. It is gitignored by the `.env.*` rule, so it cannot be committed
by accident — and because the override lives in a file rather than in your shell, every npm
script picks it up with no prefix.

#### b. Bring the database up

```bash
docker compose up -d
```

That runs `pgvector/pgvector:pg18` as `xor-dev-postgres`, database `xor_dev`, on port **5433**.
Stop it with `docker compose down`; add `-v` to throw the data away too.

#### c. Fill it from the shared database

A fresh container is empty. One command copies the shared database into it and then applies
this branch's own migrations on top:

```bash
npm run db:refresh-local             # dry run — prints the plan, touches nothing
npm run db:refresh-local -- --apply  # do it
```

Around 5 MB, a few seconds. Run it again whenever main has moved on — it is repeatable, and
re-running is the normal way to get back to a clean base.

| Flag             | Effect                                                       |
| ---------------- | ------------------------------------------------------------ |
| _(none)_         | Dry run. Prints source, target and the four steps            |
| `--apply`        | Dump, drop, restore, migrate                                 |
| `--skip-migrate` | Stop after the restore, leaving the database at main's state |

**Why a script rather than three commands.** The obvious version — `pg_dump` on your machine,
`docker cp`, `pg_restore` — needs the Postgres client tools installed on the host, which they
usually are not; the container already has them. More importantly, **the dump carries
`drizzle.__drizzle_migrations` with it**, so the local applied history becomes the shared one's
and a branch's migrations apply on top of exactly what they were written against. Seeding an
empty database instead leaves a history that matches nothing, and a migration regenerated with a
fresh timestamp — which happens whenever one has to clear a high-water mark — then re-runs
against a schema where it has already happened and dies.

> **Alternative: `npm run db:seed-all -- --apply`** writes platform master data only. Fine for
> a first look at the API, useless for reproducing anything that depends on real rows — an empty
> database has none.

**The dump holds real customer data.** It is written inside the container and deleted at the end
of the run, so nothing lands on your filesystem; if you copy one out by hand, keep it off shared
drives and delete it when you are done.

**It will not touch anything but a local database.** The target has to resolve to a loopback
host or the script refuses and says what it saw — there is no override flag. The source is only
ever read.

#### Why it is set up this way

| Decision                                    | Reason                                                                                                                                                                                          |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pgvector/pgvector:pg18`, not `postgres:18` | `hsn_import_rules.embedding` is `vector(1024)` and `mpn.hsn.repository.ts` orders by `embedding <=> $1::vector`. Without the extension that table does not restore and HSN classification fails |
| Port **5433**                               | A PostgreSQL service may already own 5432 on your machine                                                                                                                                       |
| Volume mounts at `/var/lib/postgresql`      | Postgres 18 images refuse to start on the old `/var/lib/postgresql/data` path — 18 keeps its data in a major-version subdirectory                                                               |
| Postgres **18**                             | A dump will not restore into an older major version, and the shared instance runs 18                                                                                                            |
| Not SQLite                                  | 89 `pgEnum`s, 94 `jsonb` columns, 87 `check` constraints and 53 files importing `drizzle-orm/pg-core`. SQLite has neither `jsonb` nor `ALTER COLUMN`, so the migrations would not run at all    |

On Git Bash, prefix any `docker exec`/`docker cp` of your own with `MSYS_NO_PATHCONV=1`, or a
container path like `/tmp/dump` is rewritten into a Windows one before it reaches the container.
`db:refresh-local` is unaffected — it spawns docker directly rather than through a shell.

### 4. Run migrations

`db:refresh-local --apply` already did this. Run it on its own after generating a new migration,
or after pulling one:

```bash
npm run db:status     # what is applied, and any drift — read-only, run it first
npm run db:migrate
```

> Migration SQL in `migrations/` is generated from the schema with
> `npm run db:generate -- --name add-email-to-users` — commit it, then apply it with `db:migrate`.

> **`db:migrate` can report success while applying nothing.** Drizzle applies a migration only
> when its journal timestamp is newer than the newest applied row, so anything below that mark is
> skipped silently. `db:migrate` prints how many it applied, and `db:status` explains a skip —
> when in doubt, check the column actually exists.

### 5. Verify the connection (optional)

```bash
npm run db:trial
```

### 6. Start the API

```bash
npm run dev      # watch mode
# or
npm run build && npm start
```

On boot the server connects to the database **first** and fails fast if it can't, so a
healthy start logs `database connected` before `API listening`. Probe it:

```bash
curl localhost:3000/health      # {"status":"ok"}              liveness
curl localhost:3000/ready       # {"status":"ready","db":true} readiness (checks DB)
```

---

## API documentation (Swagger)

Interactive API docs are generated from the Zod schemas
(`@asteasolutions/zod-to-openapi`) and served by Swagger UI — there is no hand-written
spec, so the docs never drift from validation or the response types.

- **`GET /docs`** — interactive Swagger UI
- **`GET /docs.json`** — the raw OpenAPI 3 document

```bash
npm run dev
# then open http://localhost:3000/docs
```

Protected endpoints use a bearer token: click **Authorize** in Swagger UI and paste a
Cognito **access token** (obtained from `POST /api/v1/auth/login`).

### Endpoints

All API routes are under `/api/v1`. Auth routes are public; the rest need a bearer token,
and org-scoped routes resolve the caller's role for the org in the path.

| Method & path                                          | Auth   | Description                                            |
| ------------------------------------------------------ | ------ | ------------------------------------------------------ |
| `POST /api/v1/auth/signup`                             | public | Create user + organization; the signer becomes owner   |
| `POST /api/v1/auth/confirm`                            | public | Confirm signup with the emailed code                   |
| `POST /api/v1/auth/login`                              | public | Exchange email/password for Cognito tokens             |
| `GET  /api/v1/me`                                      | bearer | Current user + their memberships (org ids and roles)   |
| `POST /api/v1/orgs/:orgId/component-sourcing/projects` | owner  | Create a project in the org (owner only) — placeholder |
| `GET  /health`                                         | none   | Liveness (process up)                                  |
| `GET  /ready`                                          | none   | Readiness (checks the database)                        |

> Health/readiness probes live outside `/api/v1` so load balancers and the container can
> reach them at a stable path.

---

## Scripts

| Script                     | Does                                                                                    |
| -------------------------- | --------------------------------------------------------------------------------------- |
| `npm run dev`              | Start with hot reload (tsx watch)                                                       |
| `npm run build`            | Compile TypeScript to `dist/`                                                           |
| `npm start`                | Run the compiled server                                                                 |
| `npm run typecheck`        | Type-check without emitting                                                             |
| `npm run format`           | Format the codebase with Prettier                                                       |
| `npm run db:generate`      | Generate a migration from the schema (Drizzle Kit)                                      |
| `npm run db:migrate`       | Apply pending migrations                                                                |
| `npm run db:status`        | Report drift the other two cannot — read-only                                           |
| `npm run db:refresh-local` | Rebuild the LOCAL database from the shared one, then migrate. Dry run without `--apply` |
| `npm run db:seed-all`      | Bring an EMPTY database to a usable state — migrations, masters, platform orgs          |
| `npm run db:studio`        | Browse tables in Drizzle Studio                                                         |
| `npm run db:trial`         | RDS connectivity check through the wrapper                                              |

The individual seeds no longer have their own `npm` entries: `db:seed-all` is the only way in,
and it holds the order a fresh database needs — migrations, then the data that belongs to no org,
then elecbits, then the other platform orgs. To run one of them alone:

```bash
npm run db:seed-all -- --apply --only ghp     # one step
npm run db:seed-all -- --apply --from elecbits # resume from a step
npm run db:seed-all                            # print the plan, touch nothing
```

The one-off `db:backfill-*` and `db:repair-*` scripts have been deleted. Each repaired rows that
existed at one moment, and that moment has passed; a backfill is a migration with a flag and
should have a migration's lifetime.

Every script reads `.env.local` first, so they run against your local database without a prefix.

---

## The database wrapper

Everything above the data layer depends on the `DbClient` **interface**
(`src/db/client.ts`), never on Drizzle or `pg` directly:

```ts
interface DbClient {
  orm: NodePgDatabase<Schema>; // typed query builder
  query<T>(text: string, params?: unknown[]): Promise<T[]>; // raw SQL escape hatch
  transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T>;
  healthcheck(): Promise<boolean>;
  close(): Promise<void>;
}
```

`createDbClient()` is the single place the engine is chosen. To swap ORMs later, implement
`DbClient` again and change that factory — nothing else in the codebase moves.

**The schema is the source of truth:** the Drizzle tables under `src/db/schema/` define
the schema; `npm run db:generate` produces the SQL in `migrations/` from them, and
`npm run db:migrate` applies it.

---

## Migrations

- Edit the schema in `src/db/schema/`, then run `npm run db:generate` to produce a new
  SQL migration (plus snapshot) under `migrations/`. Review and commit it.
- Apply pending migrations with `npm run db:migrate`. Drizzle records applied migrations
  in its own `__drizzle_migrations` table, and the runner takes a Postgres advisory lock
  so concurrent instances can't double-apply.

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

- **Local database:** work against the container from step 3, not the shared instance — a
  branch's migrations applied to a database everyone shares outlive the branch. `.env.local`
  is how you point at it without touching `.env`.
- **RDS networking:** when you do need the shared instance (taking a dump, checking something
  against real state), it must be reachable from your machine — either the instance is
  publicly accessible with your IP allowed on `5432`, or you tunnel through a bastion in the
  VPC. In production (ECS Fargate inside the VPC) the task reaches the private endpoint
  directly.
- **Logging:** import `logger` from `src/config/logger.ts` for app logs, or use `req.log`
  inside request handlers to carry the request id automatically. Tokens and passwords are
  redacted.

```

```
