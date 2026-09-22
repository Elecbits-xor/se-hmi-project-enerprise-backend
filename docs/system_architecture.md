# XOR for Enterprise — Technical Architecture

The engineering blueprint: stack, components, request lifecycle, security, infrastructure,
and CI/CD. This is the *system* architecture; the data model and APIs are in their own docs.

---

## 1. Technology stack

| Layer | Choice | Notes |
|---|---|---|
| Frontend | React (SPA) | Three portal UIs (customer, vendor, Elecbits) served from one app or split builds |
| Backend | Node.js (Express or NestJS) | Stateless REST API |
| Database | PostgreSQL on **AWS RDS** | Single primary; read replica added later if needed |
| Auth | **JWT, stateless** | Access + refresh tokens; no server session store |
| File storage | **AWS S3** | Logos now; BOM/quote files later |
| Email | **AWS SES** (recommended) | Transactional: credentials, invite links, notifications. Postmark/SendGrid as swap-in |
| Containerization | Docker | One image for the API, one for the frontend (or static to S3/CDN) |
| Orchestration | **AWS ECS Fargate** | Serverless containers; no EC2 to manage |
| Load balancing | **AWS ALB** | In front of Fargate tasks; TLS termination |
| DNS | **GoDaddy** | Domain points at the ALB / CloudFront |
| CI/CD | **GitHub Actions** | Build → test → push to ECR → deploy to ECS |

---

## 2. High-level component view

The system is four planes: the clients, the edge (DNS + load balancer), the application
(Fargate-hosted API + frontend), and the data/integration plane (RDS, S3, SES).

```
Browser (React SPA)
        │  HTTPS
   GoDaddy DNS ──► AWS ALB (TLS)
        │
   ECS Fargate
   ├── frontend service (React, static)   ← or served via CloudFront + S3
   └── api service (Node.js)
        │
        ├──► RDS PostgreSQL   (all relational data)
        ├──► S3              (files: logos, uploads)
        └──► SES             (transactional email)
```

The React app is a static bundle; it can run as its own Fargate service behind the same
ALB, or — cheaper and faster — be pushed to S3 and served through CloudFront, with the ALB
handling only the API. Both are noted in the diagram; pick CloudFront+S3 for the frontend
unless you have a reason to containerize it.

---

## 3. Backend internal architecture (layered)

The Node.js API is organized in clear layers so business logic never touches HTTP or SQL
directly. A request passes top to bottom:

1. **Router / controller** — defines the endpoints from the API spec; parses input, returns JSON. No logic here.
2. **Middleware chain** (runs before every protected controller):
   - **Auth middleware** — verifies the JWT, loads the user.
   - **Org-context middleware** — reads `X-Org-Id` + `X-Portal`, resolves the caller's `membership`, rejects if none/suspended.
   - **Permission middleware** — `requirePermission(module, action)` runs the resolver.
   - **Validation** — schema-validates the body (e.g. Zod/Joi).
3. **Service layer** — the business logic: signup rules, first-super-admin, last-super-admin protection, relationship state machine, invite-link resolution, permission resolution. This is where the rules from the schema live. Pure, testable, no HTTP.
4. **Repository / data layer** — the only place that talks to Postgres (via an ORM like Prisma/Drizzle/TypeORM or query builder). Encapsulates queries; everything above is DB-agnostic.
5. **Integration layer** — thin clients for S3 (file put/get/presign), SES (send templated mail), and any future external service.
6. **Audit hook** — mutating services emit an `audit_log` write as part of the same transaction.

This separation is what keeps the base extensible: adding a feature = a new controller +
service + repository, reusing the same auth/permission middleware unchanged.

---

## 4. Request lifecycle (end to end)

A representative protected call — "super admin grants a member a permission":

```
1. Browser sends  PUT /api/v1/orgs/:id/members/:mid/overrides
                  Authorization: Bearer <jwt>
                  X-Org-Id: <org>   X-Portal: customer
2. ALB terminates TLS, routes to the api Fargate service
3. Auth middleware        → verify JWT signature + expiry → load user
4. Org-context middleware → resolve membership (user, org, portal); 403 if missing/suspended
5. Permission middleware  → requirePermission('users','manage_roles')
                            runs resolver: platform? super_admin? override? full_access? role default? → allow/deny
6. Validation             → check the overrides array shape
7. Service layer          → apply grants/revokes, enforce rules
8. Repository (txn)       → write membership_permission_overrides + audit_log atomically
9. Controller             → 200 with the updated effective matrix
```

Stateless throughout: any Fargate task can serve any request because nothing is held in
server memory between calls — the JWT carries identity, the headers carry context, the DB
holds state. That's what lets ECS scale horizontally.

---

## 5. Authentication & authorization

**Authentication (JWT, stateless).**
- Login verifies email + password (bcrypt/argon2 hash in `users.password_hash`) and issues a short-lived **access token** (~15 min) and a longer **refresh token**.
- The access token is a signed JWT carrying `user_id` (and minimal claims). It is *not* an org/role token — a user has many memberships, so role/permission is resolved per request from `X-Org-Id`/`X-Portal`, never trusted from the token.
- Refresh tokens rotate on use. Since there's no session store, revocation is handled by short access-token lifetimes plus a refresh-token rotation/blacklist (a small `revoked_tokens` table or a Redis set if you add Redis later).
- `must_reset_password` (set when a super admin creates a member with a temp password) forces a password change on first login before any other action is allowed.

**Authorization (the permission resolver).** Every protected route runs the same resolver, in this order:

> **Superseded.** The resolver order below (super_admin, overrides, `full_access`, role default) describes a design that never shipped. Permissions are `resource:action` keys filed in a group hierarchy with dependencies, granted per membership through groups and inline grants; roles are free-text labels and only `owner` carries meaning. See `docs/permissions/permission-approach-architecture.md` (model) and `docs/permissions/route-permission-map.md` (which key gates which route). The live gate is `checkPermission(key)` in `src/middleware/authorize.ts`, behind `PERMISSIONS_MODE`. Kept for history.

```
1. Elecbits platform member (org.is_platform_owner && portal='platform')  → ALLOW (any org)
2. role == 'super_admin'                                                  → ALLOW (own org)
3. explicit override on exact (module, action)                            → its effect
4. full_access override/role-default on that module                       → ALLOW (wildcard)
5. role default for that exact (module, action)                           → ALLOW
6. otherwise                                                              → DENY
```

This is the single security chokepoint. It reads from `memberships`, `role_permissions`,
and `membership_permission_overrides`. Cache the per-membership resolved set in memory per
request (and optionally in Redis later) to avoid repeated lookups.

**Multi-tenant data scoping.** Every query in the repository layer is scoped by the
caller's `org_id` (and relationship, for cross-org reads). Tenant isolation is enforced in
code, not by separate databases — one shared schema, every row tagged by org. Platform
members bypass the org filter (god-mode) but every such action is audited.

---

## 6. Data plane

**RDS PostgreSQL.** Single primary in a private subnet, reachable only from the Fargate
tasks' security group — never publicly exposed. Automated backups + point-in-time
recovery on. A read replica can be added later for reporting/analytics without touching
app code. Connection pooling from Node (pg-pool, or RDS Proxy if connection counts grow
with many Fargate tasks).

**S3.** Private buckets; objects accessed via time-limited presigned URLs generated by the
API, so the browser uploads/downloads directly to S3 without proxying large files through
the API. Bucket policy denies public access; CloudFront with signed URLs if you later serve
files to end users.

**SES.** All transactional mail (member credentials, relationship-request notices, invite
links, future notifications) goes through SES with verified domain + DKIM/SPF. Templates
live in code/service layer. The notification fan-out (e.g. "notify same-portal admins")
computes recipients in the service layer and enqueues SES sends.

---

## 7. Infrastructure & deployment (AWS)

**Networking.** A VPC with public subnets (ALB) and private subnets (Fargate tasks, RDS).
Only the ALB is internet-facing. Fargate → RDS and Fargate → S3/SES stay within AWS
(S3/SES via VPC endpoints or NAT).

**Compute.** ECS Fargate runs the API as a service with N tasks behind the ALB target
group. Auto-scaling on CPU/memory or request count. The frontend is either a second Fargate
service or (preferred) static files on S3 + CloudFront.

**Edge.** GoDaddy DNS points the apex/subdomains (`app.xor.elecbits.in`,
`api.xor.elecbits.in`) at the ALB (or CloudFront for the frontend). ACM provides TLS certs;
the ALB terminates HTTPS.

**Secrets.** DB credentials, JWT signing key, SES/S3 IAM access live in AWS Secrets Manager
or SSM Parameter Store, injected into Fargate tasks at runtime — never in the image or repo.

**Registry.** Docker images are stored in **Amazon ECR**.

---

## 8. CI/CD (GitHub Actions)

Pipeline on push/merge to the main branch:

```
1. Checkout
2. Install + lint + unit tests (service layer especially)
3. Build Docker image(s)
4. Authenticate to AWS (OIDC role, no long-lived keys)
5. Push image to ECR (tagged with git SHA)
6. Run DB migrations against RDS (gated/manual-approve for prod)
7. Update the ECS service (new task definition → rolling deploy)
8. Health-check via ALB target group; auto-rollback on failure
```

Recommended environment split: a `staging` ECS cluster auto-deploys on every merge; `prod`
deploys on a tagged release or manual approval. Migrations run as a one-off ECS task before
the service update so schema and code ship together. Use GitHub OIDC → an AWS IAM role so no
AWS keys are stored in GitHub.

---

## 9. Cross-cutting concerns

**Logging & monitoring.** Structured JSON logs from the API → CloudWatch Logs. ALB + ECS
metrics → CloudWatch alarms. Application errors → Sentry (or CloudWatch). The `audit_log`
table is the *business* audit trail (who did what), separate from infra logs.

**Caching (later).** Add Redis (ElastiCache) when needed for: resolved-permission caching,
refresh-token revocation lists, and rate limiting. Not required for the base — the system is
correct without it; it's a performance lever.

**Background jobs (later).** When features need async work (bulk email, file processing,
report generation), add a worker Fargate service pulling from SQS. The base has none.

**Rate limiting & WAF.** AWS WAF on the ALB for basic protection; per-IP/per-user rate
limits in the API for auth endpoints.

---

## 10. Why this architecture fits

- **Stateless API + Fargate** = trivial horizontal scaling and zero session-affinity headaches; the JWT-only choice is what enables it.
- **One shared Postgres with code-enforced tenancy** matches the data model (every row tagged by org) and keeps ops simple versus per-tenant DBs.
- **Managed AWS services (RDS, S3, SES, Fargate, ALB)** minimize the ops burden for a small team while staying in one cloud account/IAM boundary.
- **GitHub Actions → ECR → ECS** is a standard, well-trodden path with OIDC security and rolling, auto-rollback deploys.
- **The layered backend** means new features reuse the auth/permission/audit machinery untouched — the same property the database base was designed for.

---

## Component summary

| Component | Service | Role |
|---|---|---|
| DNS | GoDaddy | Domain → ALB/CloudFront |
| Edge | AWS ALB + ACM | TLS termination, routing |
| Frontend | React on S3+CloudFront (or Fargate) | Three portal UIs |
| API | Node.js on ECS Fargate | Stateless REST backend |
| Database | RDS PostgreSQL | All relational data |
| Files | S3 | Logos, uploads (presigned) |
| Email | SES | Transactional mail |
| Secrets | Secrets Manager / SSM | Runtime config |
| Registry | ECR | Docker images |
| CI/CD | GitHub Actions (OIDC) | Build, test, deploy |
| Observability | CloudWatch (+ Sentry) | Logs, metrics, alarms |
| Later | ElastiCache Redis, SQS workers, WAF | Cache, async jobs, protection |