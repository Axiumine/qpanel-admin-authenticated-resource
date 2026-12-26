# qpanel-admin-authenticated-resource

qPanel's domain service (port 4143): every domain query and mutation, `revealSecret`, statistics. Koa 3 + Apollo Server 6, Kysely over PostgreSQL, Redis cluster. Not published, not imported by anyone.
Reference: the blueprint's `marketplace-dev-admin-authenticated-resource`; when this repo is silent, do what it does.
Workspace rules (git flow, secrets, gates, CI): `../../CLAUDE.md`, not repeated here.

## Always

- ⚠️ Error codes are a contract with the SPA (`src/errors/codes.mts`): never rename one. Never put `error.message`, a stack, SQL or a value in a response, log or thrown message. (docs/traps.md#errors-and-reporting)
- ⚠️ Plaintext secrets exist only in `src/modules/secret/`; only `revealSecret` returns one. Sentry gets no error text. (docs/traps.md#secrets)
- ⚠️ Authenticate before the body is read; every Redis key comes from the keyspace, one command per key (no `DEL a b`, `MULTI`, Lua). (docs/traps.md#auth-redis-and-the-datastore-singletons)
- ⚠️ SQL values are parameters, a sort is an enum mapped to a column in code, PostgreSQL errors go through `classifyError`. (docs/traps.md#lists-sql-and-postgresql-errors)
- GraphQL enums are upper case, the database's lower (`ENUM_RESOLVERS`); a new enum value goes into the SDL in the same change. "Today" is `utcDate(ctx.now())`. (docs/traps.md#graphql-enums-and-dates)
- `.mts` sources run as they are under Node; tests load `src/index.mts` with its imports mocked, so start the service by hand after changing an import. (docs/traps.md#running-the-sources-and-the-tests)
- Integration tests: Redis only as `qpanel_dev` under `qpanel_dev:test:<run id>:`, PostgreSQL only as `qpanel_test_app`, never DDL. (same section)
- `qpanel-common` arrives only by being published; a missing helper is local, marked `// TODO(common):`. (docs/traps.md#qpanel-common)

## Read before you

Anchors are in `docs/traps.md`.

| You are about to | Read |
|---|---|
| add a module, list, sort or input rule | `README.md` "Adding a domain module", "Sorting"; #lists-sql-and-postgresql-errors, #input-rules |
| touch errors, logging, Sentry | `README.md` "Errors"; #errors-and-reporting |
| touch auth, sessions, Redis | `README.md` "The auth contract"; #auth-redis-and-the-datastore-singletons |
| touch secrets, `revealSecret`, the master key | #secrets; `../../docs/secrets-and-auth-rules.md`, `../../docs/security.md`, ADR-007 (envelope encryption) in `../../docs/adr/` |
| touch account mutations, mail, the `admin` row | #account-mutations-the-admin-row-and-email-change |
| touch the domain tree or statistics | #trees-and-statistics |
| write or run tests | `README.md` "Tests"; #running-the-sources-and-the-tests |
| face the mutation gate | `README.md` "Mutation gate"; #mutation-gate |
| change hooks, CI, env files | `../../docs/ci-and-hooks.md`, `../../docs/environments.md` |
| change or release `qpanel-common` | #qpanel-common, `../../docs/packages-and-releases.md` |
| look up tables, Redis keys, services | `../../docs/data-model.md`, `../../docs/architecture.md` |
