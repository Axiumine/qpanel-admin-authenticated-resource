# qpanel-admin-authenticated-resource

qPanel's domain service: **every domain query and mutation** (clients, domains, datacenters, secrets, statistics) behind one
authenticated GraphQL endpoint, plus a health endpoint. Port **4143**. Koa 3 + Apollo Server 5 over PostgreSQL (Kysely, through
`@thedoctorweb_agency/qpanel-common`) and the Redis cluster. One tier, one admin, no roles (ADR-004, ADR-008).

> **Status:** the wiring, the auth middleware, the error model, the health endpoint and the account operations (`session`, `me`; below) are in.
> No domain module (clients, domains, ...) exists yet. The authorization service (4142) mints the tokens; this service only reads them.

| Endpoint | What |
|---|---|
| `POST /admin-authenticated-resource` | GraphQL. Every operation needs `Authorization: Bearer access:<uuid>`. nginx maps the SPA's path onto this one (Phase 11) |
| `GET /health` | Unauthenticated, outside GraphQL: Redis `PING` and PostgreSQL `SELECT 1` as the app role |

## Layout

```text
src/
  index.mts              process entry: env files, main(), signal handlers (wiring only, exempt from coverage)
  main.mts               config + startServer, or one fixed line saying why not
  server.mts             boot order, port binding, stop()
  boot.mts               BootError and describeBootFailure (the one line a failed boot prints)
  config.mts             readConfig: the environment, names only in errors
  env.mts                env file loading for local runs (never overrides an exported value)
  datastores.mts         Redis (koa-utils' client) and PostgreSQL (qpanel-common's factory), open and close
  context.mts            AppDeps (what the service holds), RequestContext (what a resolver receives)
  app.mts                the Koa app and the Apollo server
  auth/                  parseBearer, authenticate, the Koa middleware
  errors/                codes (the contract), AppError, classify, format (Apollo formatError), handler (Koa), report
  health/health.mts      checkHealth and the /health middleware
  http/graphqlRoute.mts  POST-only route: method check, auth, JSON body, Apollo, and buildContext
  graphql/               GraphQLModule, the base root types, buildSchema, MODULES (the registry)
  modules/<domain>/      one folder per domain: typeDefs.mts, resolvers.mts, index.mts   (today: session, account)
test/
  unit/                  the whole Koa + Apollo stack over small fakes of Redis and PostgreSQL, on an ephemeral port
  integration/           the real service against `qpanel_test` and the Redis cluster
  support/               fakes, the Redis test run, the live service helper, throwaway master key files
```

## Adding a domain module

A module is a folder under `src/modules/` and one line in `src/graphql/modules.mts`. Take `src/modules/session/` as the model.

1. **`typeDefs.mts`**: SDL as a string. Declare the module's types and **extend** the roots: `extend type Query { clients: [Client!]! }`.
   Never `type Query`: the base schema owns it (`src/graphql/base.mts`). A schema with an empty `type Mutation` does not
   validate, so `type Mutation` is not in the base yet: **the first module that has a mutation adds `type Mutation` to
   `BASE_TYPE_DEFS` in the same change**, and every later module writes `extend type Mutation`.
2. **`resolvers.mts`**: a graphql-tools resolver map. The third argument is a `RequestContext`:

   | Field | What |
   |---|---|
   | `session` | `{ adminId, claims, accessKey }` of the authenticated request. Never undefined: an unauthenticated request never reaches a resolver |
   | `db` | `Kysely<Database>` as the app role (snake_case in SQL, camelCase in TypeScript) |
   | `redis`, `keys` | the Redis client and the keyspace. **Every key comes from `keys`**; never build one by hand. One command, one key: no `DEL a b`, no `MULTI`, no Lua (CROSSSLOT) |
   | `masterKeyRing` | the master key ring, loaded at boot. Only the secret module uses it |
   | `now` | the clock. Never `Date.now()` in a resolver |

3. **`index.mts`**: `export const clientModule: GraphQLModule = { name: 'client', typeDefs, resolvers }`.
4. **Register it** in `MODULES` (`src/graphql/modules.mts`).
5. **Raise errors with `AppError`**: `throw new AppError('CONFLICT')`. It carries a code and the code's fixed message, nothing else.
   Anything that is not an `AppError` reaches the client as `INTERNAL_SERVER_ERROR` and its cause goes to the log.
6. **Tests**: a unit test over `startTestApp` (`test/support/app.mts`: the real stack, fake datastores) and, for SQL, an integration test
   against `qpanel_test`. 100% coverage and a mutation score of 100 are gates.

Nothing a resolver returns may carry a secret in plaintext. The one operation that returns one is `revealSecret` (below).

## The auth contract

Every operation, introspection included, needs one header:

```text
Authorization: Bearer access:<uuid>
```

`<uuid>` is a lowercase UUID. Anything else (no header, `bearer`, two spaces, a `refresh:` token, an upper-case UUID) is refused
without a Redis read. The token is **never a key**: the service asks qpanel-common's keyspace for the key of its digest and reads
that one hash (`readAccessSession`). The access session has a TTL and never slides, so a token past its time is simply a miss.

| Outcome | HTTP | `extensions.code` | What the SPA does |
|---|---|---|---|
| no header, malformed header, or no live session behind the token | **498** | `UNAUTHENTICATED` | refresh the token and retry once (its urql `authExchange` keys on this) |
| a live session that is not the admin's (there is one tier, so this should never fire) | 403 | `FORBIDDEN` | end the session |

Authentication runs before the body is read. A Redis failure is a 500 `INTERNAL_SERVER_ERROR`: the request is refused, never let through.

## Operations

| Operation | Module | What |
|---|---|---|
| `session { expiresAt }` | `session` | when the access token stops working (its Redis TTL); the SPA schedules its refresh before it |
| `me { email }` | `account` | the admin's email, from the access hash's `email` claim: no database read. A hash with no email answers `UNAUTHENTICATED`, and the SPA's refresh writes the claim back |

## Errors

Every error that leaves the service is `{ message, extensions: { code } }`: **a code and the code's one fixed message**. No stack, no
path, no locations, no SQL text, no driver message, no validation hint ("did you mean ..."), no quoted value. The message is a constant of
`src/errors/codes.mts`, so it cannot carry data by construction. The same shape is used for an error raised outside GraphQL execution (the
body is `{ errors: [{ message, extensions: { code } }] }` with the status below) and for one raised inside a resolver (the same object
in the `errors` array of a **200** response, as GraphQL does: the client branches on `extensions.code` alone).

| Code | Status outside execution | Message | When |
|---|---|---|---|
| `UNAUTHENTICATED` | 498 | Authentication required | see above. Also a resolver that finds the session gone |
| `FORBIDDEN` | 403 | Forbidden | see above |
| `BAD_REQUEST` | 400 | Bad request | bad JSON, a body with no operation, a syntax error, a validation error, a query over the depth limit, failed CSRF prevention |
| `BAD_USER_INPUT` | 400 | Invalid input | a variable that does not coerce, or an argument a module refuses |
| `NOT_FOUND` | 404 | Not found | an unknown path, or a missing row |
| `METHOD_NOT_ALLOWED` | 405 | Method not allowed | anything but POST on the endpoint (GET included) |
| `CONFLICT` | 409 | Conflict | a unique name taken, a row still referenced |
| `PAYLOAD_TOO_LARGE` | 413 | Payload too large | a body over 100 KB |
| `RATE_LIMITED` | 429 | Too many requests | a qpanel-common `RateLimitError` (`revealSecret`, ...) |
| `INTERNAL_SERVER_ERROR` | 500 | Internal server error | anything else. **Masked**: the cause goes to `src/errors/report.mts` as a name and a code, never a message or a stack |

**The codes are a contract with the SPA.** Never rename one. A new one goes in `src/errors/codes.mts` with its message and in this table.

Apollo runs with `csrfPrevention: true`, stack traces off, introspection off when `NODE_ENV=production`, a query depth limit of 10, batching off
and no landing page (a GET never reaches it). The endpoint is POST only, and the only body type read is JSON.

## Health

`GET /health` answers `200 {"status":"ok","redis":true,"postgres":true}` or `503 {"status":"unavailable", ...}` with the flag of the store that
failed. A probe that takes over 2 seconds counts as failed. No error text is ever in the body. The Redis probe is a `PING` through the
cluster client as `qpanel_dev` (or the environment's user), the PostgreSQL probe is `SELECT 1` as `qpanel_<env>_app`, so a revoked grant or a
changed password shows here.

## Boot

`yarn start` checks, in this order, and stops at the first failure with one fixed line and exit code 1:

1. the environment (`ConfigError`: variable names, never values);
2. **the master key ring**, read from `QPANEL_MASTER_KEY_PATH` with qpanel-common's `readMasterKeyRing` (a regular file, not a link, mode 0600).
   Failure: *The master key file cannot be read: check QPANEL_MASTER_KEY_PATH, that the file is a regular file (not a link), and that its mode is 0600.*
   The reader's own message and cause are dropped, because for a key file a parser excerpt is a key;
3. the datastores, opened;
4. the Redis namespace: `REDIS_KEY` must name a namespace the services seeded (qpanel-common's `assertRedisNamespace`). A wrong prefix would make
   every request answer 498 while the service looked healthy;
5. PostgreSQL answers `SELECT 1` as the app role;
6. Apollo starts and the port is bound.

A failure after step 3 closes the datastores first. SIGINT and SIGTERM stop the server, Apollo and the datastores, then exit 0.

## Environment

| Variable | Needed | What |
|---|---|---|
| `REDIS_IS_CLUSTER` | yes | must be `1` |
| `REDIS_DB1_HOST` `REDIS_DB1_PORT` ... `REDIS_DB3_*` | yes | the three root nodes. Names fixed by `@axiumine/koa-utils` |
| `REDIS_USERNAME` `REDIS_PASSWORD` | yes | the ACL user of the environment (`qpanel_dev`, `qpanel_staging`, `qpanel_prod`) |
| `REDIS_KEY` | yes | `qpanel_<env>:`, trailing colon included. The prefix of every key |
| `DATABASE_URL` | yes | the **app role's** URL (`qpanel_<env>_app`), never a migrator or a superuser |
| `QPANEL_MASTER_KEY_PATH` | yes | the master key file (read once at boot) |
| `PORT` | no | default 4143; `0` asks for a free one |
| `NODE_ENV` | no | `production` turns introspection off |
| `TRUST_PROXY` | no | `1` behind nginx |
| `DSN` | no | reserved for Sentry; not read yet |
| `DATABASE_URL_TEST` | tests | `qpanel_test_app` on `qpanel_test`; the test helper refuses any other role or database |
| `QODANA_TOKEN` | hooks | this repository's Qodana project token (`env.example`) |

The service reads its environment from the process (direnv, systemd, CI). `src/index.mts` also loads `.env.shared` and `.env` by walking up from
the working directory, never overriding a value that is already set, so a plain `yarn start` works in a workspace shell. The names of what it set are
never printed with a value. Templates: `env.example` here, `env.shared.example` at the workspace root.

## Development

Node 26.13.1 (`.nvmrc`), Yarn 4.18.1 through corepack. The sources are `.mts` and run as they are (Node strips the types): imports name their files
with the `.mts` extension, `tsconfig.json` has `erasableSyntaxOnly`, and there is no build step. Arm the git hooks once per clone with
`./scripts/bootstrap.sh` from the parent workspace.

| Command | What |
|---|---|
| `yarn start` | run the service (`node src/index.mts`) |
| `yarn dev` | the same with `node --watch` |
| `yarn lint` / `yarn lint:check` | ESLint + Prettier, fixing / checking |
| `yarn typecheck` | `tsc` over `src/`, `test/` and the vitest configs |
| `yarn test:unit` / `yarn test:integration` | one vitest project each |
| `yarn test:cov` | both projects, 100% on statements, branches, functions and lines, then `scripts/coverage-audit.mjs` |
| `yarn semgrep:ci` | SAST with the vendored rules in `semgrep/`, plus this service's own (`semgrep/custom.yml`) |
| `yarn test:mutation` | Stryker, mutation score 100. **Never by hand**: `pre-push` and CI run it |

The gates are the same in `.githooks/` and in `.github/workflows/gates.yml`. Never lower a threshold or remove a gate.

### Tests

- **Unit** (`test/unit/`): the real Koa and Apollo stack on an ephemeral port, called with `fetch`, over a fake Redis (`test/support/fakeRedis.mts`, logs every
  command) and a Kysely over a recording driver (`fakeDb.mts`). Sessions are fixtures. The master key tests use throwaway files in the OS temp directory
  (symlink, wrong mode, invalid contents, missing), never the real key.
- **Integration** (`test/integration/`): the real service. PostgreSQL as `qpanel_test_app` on `qpanel_test` (migrated already; a service never runs
  DDL). Redis as `qpanel_dev` under `qpanel_dev:test:<run id>:`: the helper refuses any other user, mints a unique run id per test file, and deletes
  exactly the keys it saw (the ACL has no `SCAN`). Sessions are written with qpanel-common's `createSession`, and the Keygrip record the namespace
  check needs is seeded under the prefix with a throwaway key. **Nothing here reads or writes the `admin` row**, and no test counts rows.
  `@axiumine/koa-utils`' Redis client is a singleton built from `REDIS_*` at first import, so a file that boots the service boots it once.

## Preparing `revealSecret`

Not implemented. The pieces it needs are already in place, so adding it is a module (and the `type Mutation` line):

- **Where**: `src/modules/secret/`, the only folder allowed to call `decryptSecret` (semgrep rule `qpanel-decrypt-only-in-secret-module`).
- **Master key**: `context.masterKeyRing`, read once at boot. A service that cannot read the file never starts (above).
- **Rate limit**: `assertUnderRateLimit(context.redis, context.keys, RATE_LIMITS.revealSecret, context.session.adminId)`, 30 per minute per admin, before
  any database read. Over the limit it throws qpanel-common's `RateLimitError`, which the error model already answers as `RATE_LIMITED` (429).
- **Audit**: one `audit_event` row in the same request, `action = 'secret_revealed'`, `entity_type = 'secret'`, `entity_id` the secret's id, an empty `detail`
  (parent `docs/data-model.md`), written by the app role (append-only: it has `INSERT` and no `UPDATE` or `DELETE`). Never the plaintext.
- **Shape**: `revealSecret(id)` is a **mutation** (never cached), so it is the module that adds `type Mutation` to the base schema.
- **Plaintext**: returned by this one mutation and by nothing else; never logged, never in an error (`AppError` carries no data). List and detail queries return
  `hasSecret` and masked values only. `decryptSecret` raises one error for every failure, which the error model masks as 500.

## CI

`.github/workflows/gates.yml` runs on the owner's self-hosted runners only and runs every gate in full: semgrep, trivy, lint, types, `yarn test:cov`
(unit and integration) and `yarn test:mutation`. Qodana stays local (it needs a token).

- **Redis**: a throwaway three-master Redis 8.10.3 cluster in Docker (`--network host`, ports derived from the run id), with the `qpanel_dev` ACL user
  created as qpanel-db-setup's `redis/bootstrap-acl.sh` does, and checked with `ACL DRYRUN` (prefix allowed, another key refused, `SCAN` refused).
- **PostgreSQL**: a 18.7 `services:` container pinned by digest, with the roles `qpanel_test_migrator` and `qpanel_test_app` and the database
  `qpanel_test` created by a short inline script that mirrors `sql/bootstrap.sql -v env=test` (same attributes, same grants). **No migration runs and no
  schema exists in CI**, because this skeleton reads no table: its tests need the app role to connect and answer `SELECT 1`.
- **Why not run `sql/bootstrap.sql` and the migrations**: they live in qpanel-db-setup, which this job cannot read without a token, and no npm token and no
  token for another repository ever lives on GitHub. The first domain module that reads a table needs them. The way that keeps the rule is a **private npm
  package of the migrations** (`@thedoctorweb_agency/qpanel-db-setup`), published by the owner with 2FA exactly like qpanel-common (`yarn upload`, then approval),
  and installed here as a dev dependency: the runner host's own read-only token resolves it, as it does `qpanel-common`. The job then runs the package's
  migration runner against the throwaway database. This repository cannot publish it; qpanel-db-setup needs `private` replaced by a restricted `publishConfig`,
  a `files` list and a version first. Until then the job covers everything the skeleton does.

## Deviations and loose ends

- `session { expiresAt }` has no `rememberMe`: that value lives on the refresh hash, which this service does not read, and the access hash holds only `adminId` and
  the claims the login service chose.
- Error reporting is a log line (`src/errors/report.mts`): Sentry (`DSN`, with its own scrubbing) is a later change.
- Apollo's `stopOnTerminationSignals` is off: the process entry owns SIGINT and SIGTERM.
