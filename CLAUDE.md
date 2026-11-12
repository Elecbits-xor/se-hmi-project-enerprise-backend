# CLAUDE.md

Guidance for Claude (and any AI assistant) working in this repository. These are the
house rules: how we structure code, comment it, and keep it production-grade. Follow them
unless a maintainer explicitly overrides. When in doubt, **match the surrounding code. If it's still unclear, ask questions.**

---

## 1. Golden rules (non-negotiable)

1. **Match the existing code.** Naming, comment density, file layout, error handling — a
   new file should look like it was written by the same person as the file next to it.
2. **Functions, not classes.** Model code as arrow functions and factory functions with
   explicit dependency injection — no `class`, `new`, or `this`. State and dependencies
   live in closures. `src/features/auth/` is the reference implementation. See §3.
3. **Respect the layers.** Routes/controllers → middleware → services → repositories →
   the DB wrapper. Never skip a layer (e.g. no SQL in a controller).
4. **The database is reached only through `DbClient`.** Do **not** import `drizzle-orm`
   or `pg` anywhere except `src/db/client.ts` and the repository layer. See §4.
5. **Read `process.env` only in `src/config/env.ts`.** Everything else imports `env`.
6. **No `console.*` in application code.** Use the logger (§6). CLI scripts in
   `src/scripts/` are the only exception. **Add logs wherever they'd help** operate
   or debug the system — notable events, external calls, recovered errors, unusual
   branches. Prefer `req.log` in request flow, keep them structured and secret-free,
   and pick the level deliberately (§6). When in doubt, log it.
7. **It must typecheck.** `npm run typecheck` passes before you call something done.
   `strict` is on, including `noUnusedLocals`/`noUnusedParameters`.
8. **Never commit secrets.** No real credentials in code, `.env.example`, or comments.
9. **Don't add a dependency without reason.** Prefer the standard library and what's
   already installed. If you add one, say why.
10. **Document every endpoint in Swagger.** Docs are generated from the Zod schemas —
    adding/changing a route means registering it in the feature's `<feature>.docs.ts`
    (request + response are Zod, no hand-written spec) in the same change. See §14.

---

## 2. Project conventions

- **Language:** TypeScript, ESM (`"type": "module"`), Node 22.
- **Import paths are extension-ful:** local imports end in `.js` (e.g.
  `import { env } from './config/env.js'`) — required by NodeNext resolution even though
  the source is `.ts`. Always include it.
- **One responsibility per file.** Files are small and named for what they hold.
- **`createApp()` builds the app; `server.ts` runs it.** Keep side-effects (listening,
  signal handlers) out of importable modules so tests can import freely.

---

## 3. Architecture & layering

A request flows top-to-bottom; each layer only knows the one below it:

```
route / controller   parse input, shape the HTTP response — NO business logic
  → middleware        auth, org-context, validation, req.db, logging
    → service         business rules (the "why"); pure, testable, no HTTP, no SQL
      → repository    the ONLY place that builds queries (via req.db / DbClient)
        → DbClient    the swappable DB seam (Drizzle + pg live behind it)
```

- **Controllers** stay thin: read the validated body, call a service, return JSON. No `db`
  calls here.
- **Services** hold the rules (permission resolution, last-super-admin protection,
  relationship state machine…). They take dependencies (a repo, the logger) as arguments
  — don't reach for singletons inside them where it makes them untestable.
- **Repositories** are the only code that talks to the database, and only through the
  `DbClient` they're given. Return domain types, not raw driver rows where avoidable.

### Feature module layout

A feature's code lives together under `src/features/<feature>/`, split by layer:

```
src/features/<feature>/
├── <feature>.routes.ts       # Router: validateBody(schema) + controller per path
├── <feature>.controller.ts   # HTTP only: read validated body, call service, send response
├── <feature>.service.ts      # business logic; orchestrates repos + external services
├── <feature>.repository.ts   # the ONLY place that touches the DB (via injected DbClient)
├── <feature>.schema.ts       # Zod request schemas + inferred input types
├── <feature>.types.ts        # domain / response types
├── <feature>.dto.ts          # pure row -> response DTO mappers (no I/O, no DI)
└── index.ts                  # public surface (export the router + public types only)
```

**DTO mapping lives in `<feature>.dto.ts`, never inline in the service.** A service
that returns a row-shaped response delegates the row -> DTO conversion to a pure
`toX(row): XDto` function in the DTO module. Keeping it there means services read as
rules + orchestration only, and — because each mapper's return type is the
`z.infer<>` DTO — a schema change fails to compile until the mapper is updated, so
the response can't silently drift from what's documented. Mappers are pure (no
`await`, no repo, no logger); anything that must fetch or aggregate from several
sources stays assembled in the service.

### Functions + DI (the canonical pattern)

Factory functions take dependencies and return an object of arrow functions. Derive the
type with `ReturnType` — never hand-write an interface that can drift.

```ts
// repository — a factory closing over the injected DbClient
export const createUserRepository = (db: DbClient) => ({
  findByEmail: async (email: string): Promise<UserRow | undefined> => {
    const rows = await db.orm.select().from(users).where(eq(users.email, email)).limit(1);
    return rows[0];
  },
});
export type UserRepository = ReturnType<typeof createUserRepository>;

// service — receives its deps; no globals, no `new`, no `this`
export const createUserService = (deps: { repo: UserRepository }) => {
  const { repo } = deps;
  const getByEmail = async (email: string) => {
    const user = await repo.findByEmail(email);
    if (!user) throw createError(404, 'User not found', { code: 'USER_NOT_FOUND' });
    return user;
  };
  return { getByEmail };
};
export type UserService = ReturnType<typeof createUserService>;

// controller — composition root wires deps from the request-scoped db
const service = (req: Request) =>
  createUserService({ repo: createUserRepository(req.db) });
```

When you add a feature, create this file set under `src/features/<feature>/` and reuse the
existing auth/permission/audit machinery. Don't modify the base (`src/db/schema`, the
resolver) to bolt on a feature.

---

## 4. Database rules

- **`DbClient` is the seam.** Code against the interface in `src/db/client.ts`
  (`orm`, `query`, `transaction`, `healthcheck`, `close`). To change ORMs you rewrite that
  one file — so don't leak Drizzle/`pg` types into services or controllers.
- **The schema is the source of truth.** Make all schema changes in `src/db/schema/`. After updating the schema, generate a migration using:

  ```bash
  npm run db:generate -- --name <meaningful-migration-name>
  ```

  For example:

  ```bash
  npm run db:generate -- --name add-email-to-users
  ```

  Always give migrations a **clear, descriptive name** that reflects the schema change. Review the generated SQL migration under `migrations/`, commit it to version control, and then apply it with:

  ```bash
  npm run db:migrate
  ```

  **Never** hand-edit generated SQL or use `drizzle-kit push`.

- **Migrations are generated and applied, never written.** The rules below are not style —
  each one is a failure this repository has already had:

  - **Run `npm run db:status` before generating and after applying.** It reports what
    `db:generate` and `db:migrate` do not: applied rows the journal does not know about, and
    migrations committed without their snapshot. It is read-only.
  - **Commit `migrations/*.sql`, `migrations/meta/<n>_snapshot.json` and
    `migrations/meta/_journal.json` in the SAME commit.** A migration whose snapshot is missing
    makes the next `db:generate` diff against an older schema and re-emit tables that already
    exist — output that cannot be salvaged by trimming it.
  - **If generated SQL looks wrong, fix the cause and regenerate.** Trimming the file by hand
    leaves the snapshot describing a schema that was never created.
  - **Do not edit `when` in `_journal.json`.** Drizzle applies a migration only when its `when`
    is newer than the newest applied row, so an edited timestamp can make a migration
    unapplicable — silently, while `db:migrate` reports success.
  - **Apply only when the branch is about to merge.** Applying from a branch that is later
    dropped leaves a row recorded for a migration that exists nowhere, and its timestamp then
    hides every migration created before it.
  - **Verify against the database, not the log line** — does the table, column or constraint
    actually exist? `db:migrate` now reports how many migrations it applied, which is the
    quickest first check.

- **Migrations apply under a Postgres advisory lock** so concurrent instances on boot
  can't double-apply. Commit the generated `*.sql` and the `meta/` journal together.
- **Parameterize every query.** Use bound params (`$1`) or the query builder. Never
  string-concatenate user input into SQL.
- **Drizzle (`db.orm`) is the default; raw SQL (`db.query`) is the exception.** Raw SQL
  is not type-checked: the row type you pass is an unchecked assertion, so a column renamed
  in `src/db/schema/` breaks it at runtime, not at compile time. Use `db.query` only when
  Drizzle can't express the query cleanly (e.g. `FOR UPDATE`, CTEs, window functions,
  complex upserts or aggregates), and add a one-line comment saying why. Simple
  selects, inserts and updates — even ones with enum values or `IN` lists — go through
  `db.orm`.
- **Multi-tenant scoping is mandatory.** Every query that reads tenant data is scoped by
  the caller's `org_id` (and relationship for cross-org reads). Platform/god-mode access
  is the audited exception, not the default.
- **Mutations that matter are transactional and audited** — write the change and its
  `audit_log` row in the same `transaction()`.

---

## 5. Config & secrets

- All env access goes through `src/config/env.ts`; add new vars there with validation
  (`required`, `bool`, `list`) and a one-line comment on what they do.
- Document every new var in `.env.example` with a **placeholder**, never a real value.
- Secrets come from the environment (Secrets Manager / SSM in prod), never from the repo.

---

## 6. Logging

- Import `logger` from `src/config/logger.ts` for app/startup logs.
- Inside request handlers prefer **`req.log`** — it carries the request id automatically.
- **Structured, not interpolated:** `logger.info({ orgId, userId }, 'org created')`, not
  `logger.info(\`org ${orgId} created\`)`. The object is queryable in CloudWatch; the
  message is a stable human label.
- Pick the level deliberately: `debug` (dev detail), `info` (normal events), `warn`
  (recoverable/4xx), `error` (handled failure/5xx), `fatal` (process must exit).
- Never log secrets, tokens, passwords, or full request bodies. Redaction exists as a
  safety net, not a license to be careless.

---

## 7. Error handling

- **Fail fast on startup** (e.g. missing env, no DB) — crash with a clear `fatal` log
  rather than booting half-working.
- In request flow, throw; let the central `errorHandler` translate to a response. Don't
  scatter `try/catch` that swallows errors and returns `200`.
- Catch only when you can add value (context, cleanup, a fallback). Re-throw otherwise.
- Validate input at the boundary with `validateBody(schema)` (Zod) on the route; the
  controller reads the parsed body as `const data: XInput = req.body`. Services may assume
  valid input.

---

## 8. Comments — how we write them

Comments explain **why**, not **what**. The code already says what it does; a good comment
captures the reasoning, the constraint, or the non-obvious consequence that the next person
(or the next model) would otherwise have to rediscover.

**Do:**

- Explain intent and trade-offs:
  ```ts
  // Keep-alive must outlive the ALB idle timeout or the LB can reuse a socket the
  // server just closed -> intermittent 502s. headersTimeout must be a touch higher.
  const KEEP_ALIVE_TIMEOUT_MS = 65_000;
  ```
- Justify a deliberate, surprising choice:
  ```ts
  // Raw pg on purpose: migrations must not depend on the ORM they may outlive.
  ```
- Give modules/exports a short doc comment on their role and how they fit the layering
  (see the headers in `client.ts`, `env.ts`, `requestLogger.ts` for the house style).
- Flag the rule a piece of code enforces:
  ```ts
  // Last-super-admin protection: cannot remove the final super_admin of an (org, portal).
  ```

**Don't:**

- Restate the code: `// increment i` above `i++`. Delete these.
- Leave commented-out code. Git is the history; remove dead code.
- Write a comment that will silently go stale (avoid repeating exact values/types the
  code already states; describe the _reason_ they're set that way).
- Over-comment trivial, self-evident lines. **Match the density of the surrounding file** —
  hot, subtle code (timeouts, the permission resolver, transactions) earns more comments;
  plain glue earns fewer.

Style: full sentences, present tense, wrap around the file's width. Use `//` for inline
reasoning and `/** ... */` doc blocks at the top of a module or exported function to state
its purpose and contract.

---

## 9. TypeScript & code style

- **No `any`.** Use precise types, generics, or `unknown` + narrowing. Prefer `type`
  aliases for shapes; let inference work where it's obvious.
- Model illegal states out of existence — enums/unions over loose strings, required fields
  over optional-and-then-asserted.
- Pure functions where practical; isolate side-effects (I/O, logging) at the edges.
- Small functions with clear names; early-return over deep nesting.
- `async/await` over raw promise chains; never leave a promise unawaited (floating).
- Treat `const` as default; `let` only when reassigning; never `var`.
- Don't disable lint/type rules to "make it pass" — fix the cause, or explain in a comment
  why the suppression is correct.

---

## 10. Naming

- `camelCase` for variables/functions, `PascalCase` for types, `UPPER_SNAKE` for
  true constants (timeouts, limits). We don't use classes (§2).
- Database columns are `snake_case` (SQL); the Drizzle/TS field names are `camelCase` —
  keep that mapping consistent with `src/db/schema`.
- Names say intent, not type: `activeMemberships`, not `arr`. Booleans read as predicates:
  `isProduction`, `mustResetPassword`.

---

## 11. Tooling, formatting & commits

- **Prettier** owns formatting — don't hand-format; run `npm run format` (config in
  `.prettierrc`). Don't fight it.
- **Husky hooks** run automatically: `pre-commit` formats staged files (lint-staged) and
  runs `typecheck`; `pre-push` runs `build`. Don't bypass with `--no-verify` to dodge a
  real failure — fix the failure.
- **Commit messages:** `type :message` (note the space), lower-case, imperative, concise.
  Allowed types: `feat`, `fix`, `docs`, `chore`, `refactor`, `test`, `build`, `ci`.
  Example: `feat :add relationship invite-link resolution`. Do **not** add AI/tool
  attribution lines.
- **Branches:** `type/short-kebab-desc`, e.g. `feat/invite-links`, `chore/dev-tooling`.

---

## 12. Security habits (production)

- Parameterized queries only (§4). Validate and bound all external input.
- Enforce tenant isolation on every data path; treat cross-org access as a deliberate,
  audited decision.
- Never trust client-supplied identity/role — resolve it server-side per request from the
  caller's membership, not from the token payload.
- Set sane limits (body size, timeouts, rate limits) and keep security middleware
  (helmet/cors) configured, not removed.

---

## 13. Before you say "done"

- [ ] `npm run typecheck` passes.
- [ ] `npm run format` applied (or hooks will do it on commit).
- [ ] New env vars are in `env.ts` **and** `.env.example` (placeholder only).
- [ ] Schema change: edited `src/db/schema/`, ran `npm run db:generate`, committed the
      generated `*.sql` **and** `meta/` journal.
- [ ] DB access stays behind `DbClient`; no `pg`/`drizzle` imports leaked upward.
- [ ] Raw `db.query` is used only where Drizzle can't express the query cleanly, with a comment saying why.
- [ ] Logs are structured, secret-free, at the right level.
- [ ] Consequential mutations write an `audit_log` row in the same transaction.
- [ ] New/changed endpoints are registered in the feature's `<feature>.docs.ts`
      (Zod request + response), and `/docs.json` reflects them.
- [ ] Added/changed/removed routes follow §15 (permission key, seed, `PERMISSIONS`,
      `checkPermission`, database rows).
- [ ] Comments explain _why_; no dead/commented-out code; density matches the file.
- [ ] No unrelated changes bundled in. Scope the diff to the task.

---

## 14. API documentation (Swagger)

Every endpoint is documented in an OpenAPI 3 document **generated from the Zod
schemas** (`@asteasolutions/zod-to-openapi`) and served by Swagger UI. **This is
mandatory, not optional** — an endpoint that isn't registered is considered
unfinished. The doc is served at **`GET /docs`** (UI) and **`GET /docs.json`** (raw).

**Everything comes from Zod — there is no hand-written spec.** Both request _and_
response schemas are Zod, so the docs can't drift from the code or the types:

- **Request** schemas: the same ones used by `validateBody(...)` in `<feature>.schema.ts`.
- **Response** schemas: also Zod, in `<feature>.schema.ts`, tagged with `.openapi('Name')`
  for a clean reusable component. The TS response types are `z.infer<>` of these (see
  `<feature>.types.ts`) — **never** hand-write a response interface.
- **Import `z` from `src/shared/zod.js`** (not from `'zod'`) in any file whose schemas
  are documented — it applies the `.openapi()` extension in the correct order.

To add/change an endpoint:

1. Define request/response schemas in `<feature>.schema.ts` (response tagged `.openapi()`).
2. Register the path in `<feature>.docs.ts` via `registry.registerPath({ ... })` — set
   `tags`, `summary`, `security: [{ bearerAuth: [] }]` for protected routes, `request`
   (`params`/`body` via the `jsonBody` helper), and `responses` (`jsonResponse` /
   `errorResponse` helpers). Copy an existing entry as the template.
3. Wire the feature's `register*Docs` into `buildOpenApiDocument()` in `src/docs/openapi.ts`
   (once per feature).

Errors use the shared `errorResponse(...)` / `apiErrorSchema` (`ErrorResponse` component).

---

## 15. Permissions when a route is added, changed or removed

Whenever a route is added, changed or removed, do every step below in the same change: code,
seed file, constants, gate, Swagger and the local database.

### When you add a new API route

1. Decide if it needs a permission.
   - Normal org work (view, create, approve and so on): yes.
   - Members, invites or access management: no. Use `requireOwner`.
   - Login, `/me`, reference lists, webhooks: no gate at all.
2. Check if a key already exists in `src/shared/constants/permissions.ts`. If one fits, reuse
   it and skip to step 6.
3. Add the new key to `permission-seed.json`. Do this once for each face (customer, vendor) the
   route is on:
   - the permission row;
   - a link to its feature group;
   - a link to Standard Access for everyday actions (view, create, update). Leave it out for
     sensitive ones (issuing POs, sending RFQs, stock adjustments, approvals, money or quality
     sign-off);
   - a dependency on the same resource's `:view` key (skip this when the new key is itself a
     `:view`).
4. Add the key to `PERMISSIONS` in `src/shared/constants/permissions.ts`.
5. Run the "Add a key" SQL on the local database (see "Running the SQL"). Without these rows
   the route returns 403 for everyone except owners.
6. Put `checkPermission(PERMISSIONS.X.Y)` on the route, before validation and the controller.
7. Add the route to Swagger in `<feature>.docs.ts`.
8. Run `npm run typecheck` and the seed check. If either fails, fix it and run it again.

### When you change an existing route

- Only the code changed (logic, body, response): update Swagger. Nothing changes for
  permissions.
- The route now does a different action (for example, it used to view and now it approves):
  treat it as a new key and follow steps 2 to 6 above. Then check whether the old key is still
  used anywhere. If it isn't, remove it as described in the next section.
- Only the path or method changed: keep the same `checkPermission` and update Swagger.

### When you remove a route

1. Delete the route, along with its controller, service and repository code if nothing else
   uses them.
2. Remove it from Swagger.
3. Check if its permission key is still used by any other route. Search for
   `PERMISSIONS.X.Y`.
   - Still used: stop here.
   - Not used anymore:
     - remove it from `permission-seed.json`: the permission row, its group links and its
       dependencies;
     - remove it from `PERMISSIONS`;
     - run the "Remove a key" SQL on the local database.
4. Run `npm run typecheck` and the seed check.

### Seed check

```bash
npx tsx -e "import('./src/features/permissions/seed/permission-seed.ts').then(m => console.log('seed ok', m.permissionSeed.permissions.length))"
```

It prints `seed ok <count>`, or throws listing every problem in the file.

### SQL examples

Use the same ids and values as the rows you added to `permission-seed.json`. Ids follow
`perm_<face>_<resource>_<action>` and `grp_<face>_<area>` (dashes become underscores).
Permission rows are data, not schema: **never put them in `migrations/`.**

**Check first (read-only):**

```sql
SELECT id, key, portal_type FROM permissions WHERE key = 'iqc-task:approve';
SELECT id, key FROM permission_groups WHERE org_id IS NULL AND id = 'grp_customer_iqc_task';
SELECT * FROM permission_group_permissions WHERE permission_id = 'perm_customer_iqc_task_approve';
SELECT * FROM permission_dependencies WHERE permission_id = 'perm_customer_iqc_task_approve';
```

**Add a key** (one transaction, in this order, safe to run twice):

```sql
BEGIN;

-- 1. The permission (one row per face).
INSERT INTO permissions (id, key, resource, action, portal_type, description) VALUES
  ('perm_customer_iqc_task_approve', 'iqc-task:approve', 'iqc-task', 'approve', 'customer', 'Approve IQC tasks.')
ON CONFLICT (id) DO NOTHING;

-- 2. Only for a brand-new feature group: the group, then where it sits in the tree.
--    org_id stays NULL, which marks it as a system group.
INSERT INTO permission_groups (id, key, name, portal_type, org_id, description) VALUES
  ('grp_customer_<area>', 'customer-<area>', '<Label>', 'customer', NULL, '<What it covers>')
ON CONFLICT (id) DO NOTHING;
INSERT INTO permission_group_children (parent_group_id, child_group_id) VALUES
  ('<parent group id>', 'grp_customer_<area>')
ON CONFLICT DO NOTHING;

-- 3. The key's groups: its feature group, plus Standard Access if members get it by default.
INSERT INTO permission_group_permissions (group_id, permission_id) VALUES
  ('grp_customer_iqc_task', 'perm_customer_iqc_task_approve'),
  ('grp_customer_standard_access', 'perm_customer_iqc_task_approve')
ON CONFLICT DO NOTHING;

-- 4. Any non-view action depends on the same resource's view.
INSERT INTO permission_dependencies (permission_id, depends_on_permission_id) VALUES
  ('perm_customer_iqc_task_approve', 'perm_customer_iqc_task_view')
ON CONFLICT DO NOTHING;

COMMIT;
```

Don't write `membership_groups` / `membership_permissions` rows: members who already hold the
linked group get the new key automatically.

**Remove a key:**

```sql
BEGIN;
-- Group links, dependencies and member grants (membership_permissions) all reference
-- permissions with ON DELETE CASCADE, so this one delete removes them too.
DELETE FROM permissions WHERE id = 'perm_customer_iqc_task_approve';
COMMIT;
```

### Running the SQL

Run the SQL on the local database. Write it to a temporary `.sql` file (outside the repo), then
run this from the backend folder. It reads the `PG*` values from `.env` and refuses to run
unless `PGHOST` is `localhost` or `127.0.0.1`. Keep it on one line: on Windows, `npx`/`.cmd`
shims break multi-line `-e` scripts.

```bash
SQL_FILE=/path/to/change.sql node --env-file=.env -e "const pg=require('pg'),fs=require('fs');if(!['localhost','127.0.0.1'].includes(process.env.PGHOST))throw new Error('Refusing: PGHOST is '+process.env.PGHOST+', not local');const c=new pg.Client({connectionTimeoutMillis:5000});c.connect().then(()=>c.query(fs.readFileSync(process.env.SQL_FILE,'utf8'))).then(r=>{for(const x of [r].flat())console.log(x.command,x.rowCount,JSON.stringify(x.rows))}).catch(e=>{console.error('FAILED:',e.code||'',e.message);process.exitCode=1}).finally(()=>c.end())"
```

1. Run the read-only checks.
2. Run the change (inserts for a new key, the `DELETE` for a removed key).
3. Run the checks again to confirm the database matches `permission-seed.json`.
4. If it fails, fix the SQL or the seed and run it again.
