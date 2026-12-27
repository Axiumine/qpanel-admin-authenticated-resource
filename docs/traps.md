# qpanel-admin-authenticated-resource: traps

Everything here was moved out of `CLAUDE.md`, which keeps only what every task needs. Open the section a task needs; the table in `CLAUDE.md` says which. Workspace rules (git flow, secrets, gates, CI) are in the parent `CLAUDE.md` and `../../docs/`.

Contents:

- [Errors and reporting](#errors-and-reporting)
- [Auth, Redis and the datastore singletons](#auth-redis-and-the-datastore-singletons)
- [Account mutations, the admin row and email change](#account-mutations-the-admin-row-and-email-change)
- [Lists, SQL and PostgreSQL errors](#lists-sql-and-postgresql-errors)
- [Input rules](#input-rules)
- [GraphQL enums and dates](#graphql-enums-and-dates)
- [Trees and statistics](#trees-and-statistics)
- [Secrets](#secrets)
- [Running the sources and the tests](#running-the-sources-and-the-tests)
- [Mutation gate](#mutation-gate)
- [Domain reminders](#domain-reminders)
- [qpanel-common](#qpanel-common)

The reference project is the blueprint's `marketplace-dev-admin-authenticated-resource`; when this file and the README are silent, do what it does.

## Errors and reporting

⚠️ **The error codes are a contract with the SPA** (`src/errors/codes.mts`, README table). Never rename one; add one in the file and the table together. Every error that leaves the service is a code and its fixed message. `AppError` takes a code and nothing else, so no data can ride in a message. Never put `error.message`, a stack, a SQL fragment or a value in a response, a log line or a thrown message. `src/errors/report.mts` logs a name and a code, nothing more.

⚠️ **Sentry gets no error text, and a process error is one line.** `logError` is the one report point. `src/errors/sentry.mts` starts Sentry (only with a `DSN`); qpanel-common's `withholdText` drops exception messages, extra data, breadcrumbs, the request and the user before its scrubber, so a bare stored secret cannot leave, and every transaction is dropped. Uncaught errors belong to `watchUncaught`, installed first: one line with name and code, events flushed, exit 1. The SDK's rejection mode stays `'none'`, and Apollo keeps `stopOnTerminationSignals: false`.

## Auth, Redis and the datastore singletons

⚠️ **Every request is authenticated before its body is read, and every Redis key comes from the keyspace.** `src/auth/` reads the access hash through qpanel-common's `readAccessSession`; a raw `access:<uuid>` key, or a key built by hand, is a bug (semgrep rule `qpanel-no-hand-built-redis-key`). One command, one key: no `DEL a b`, no `MULTI`, no Lua (CROSSSLOT on the cluster).

⚠️ **`@axiumine/koa-utils`' Redis client is a singleton** built from `REDIS_*` when the module first loads. `src/datastores.mts` imports it dynamically, after the environment is loaded, and a test file boots the real service at most once.

## Account mutations, the admin row and email change

⚠️ **A resolver never touches the `admin` row for authentication.** The session is in Redis (`me` reads the email claim, not the row). The only reads and writes of `admin` are the account mutations': the hash, email and `password_changed_at` the current password is checked against (`changePassword`, `requestEmailChange`), and the new hash (`changePassword`, only while the row still holds the checked one).
⚠️ **`changePassword` locks the whole `admin` table (`ACCESS EXCLUSIVE`) and looks at the caller's session last, before the commit.** Both are what closes the races of ADR-031: keep the lock the first statement of the transaction (a login's re-read must not slip between a revocation and the commit) and the check the last one (README `changePassword`). A test that acts in the middle of the change does it at the read of the session index (`test/integration/account.test.mts`).
**Only `test/integration/account.test.mts` and `emailChange.test.mts` touch `admin`**, under the advisory lock `ADMIN_LOCK_KEY` of `test/support/db.mts` (the same key as qpanel-public-authorization's: the table is a singleton every suite shares), with the table emptied before and after. `audit_event` cannot be cleaned: a test finds its own rows by a `User-Agent` of its own.

⚠️ **The email-change token is a credential, and mail is optional.** It goes into the link (`src/mail/messages.mts`) and nowhere else: not into the audit row, a log, an error, a report or the answer. A mail failure is reported as SocketLabs' result name only (`MailSendError`): `createMailSender` passes no `onError`, because the raw rejection can hold recipients and a receipt. The sender is koa-utils' env-free `createSocketLabsSender`, never `SocketLabsLib` (it reads `process.env`). No test reaches SocketLabs: `startLiveService` blanks or makes up the mail variables whatever the environment holds, and injects `sendMail`. `requestEmailChange` audits before it sends, and answers `MAIL_UNAVAILABLE` only after the password check.

## Lists, SQL and PostgreSQL errors

⚠️ **A list takes the same arguments in every module, and a sort is an enum mapped to a column in code** (`src/lists/lists.mts`, README "Registrars and clients"). Search text goes through `readSearchPattern` (it escapes `%`, `_` and `\`) and reaches SQL as a parameter, never in a string. Ties are broken by `id`. Never take a column name, a direction or a SQL fragment from input.

⚠️ **PostgreSQL errors are read in one place, `classifyError`, by SQLSTATE.** `ON DELETE RESTRICT` raises `23001`, not `23503`; both are `CONFLICT`. A resolver lets the statement run and never inspects a driver error. A new constraint a client can break (a unique name, a check) is a validation in the module first, and the SQLSTATE map is the net.

## Input rules

⚠️ **`domainToASCII` is the URL host parser, not a validator.** Handed `a%41.com` it answers `aa.com`, `a­b.com` becomes `ab.com`, and `a/b.com` becomes `a`. `src/input/dns.mts` therefore checks the characters first (`TYPED`: letters, digits, marks, `.`, `-`) and the A-label rules after; never call it on text that did not pass. Its result for an unconvertible text is `''`, and a name made of one label is refused by the label count, not by an empty-string test (such a test would be an equivalent mutant).

⚠️ **An id inside an input or a filter is `readReferenceId` (`BAD_USER_INPUT`); the id an operation is about is `readId` (`NOT_FOUND`).** A reference to a row that does not exist is `BAD_USER_INPUT` too: a foreign key violation would classify as `CONFLICT`, which the SPA reads as "still in use".

⚠️ **A service's price, frequency and terms are written together or not at all** (`readServiceBilling`, ADR-019's `service_billing_all_or_none`). The check lives in the module so that a caller's partial group is `BAD_USER_INPUT`; the table's constraint is the backstop and would answer a masked failure.

⚠️ **`BODY_LIMIT` is 256 KB because a registrar's icon travels as base64 in the JSON** (128 KB of file is about 171 KB of text). Lowering it breaks the icon upload; the icon's own 128 KB cap and its content check (`src/modules/registrar/icon.mts`) are what bound it. ⚠️ An SVG is stored as sent and can carry script: it is drawn through an `<img>` only (parent ADR-103).

## GraphQL enums and dates

⚠️ **GraphQL enums are upper case, the database's are lower case, and `ENUM_RESOLVERS` (`src/graphql/enums.mts`) is the bridge.** A resolver reads and answers `'one_off'`; GraphQL shows `ONE_OFF`. A value a database enum gains is added to the SDL in `base.mts` in the same change (qpanel-common's lists are the source of the mapping, the SDL the source of the schema).

⚠️ **"Today" is `utcDate(ctx.now())`.** A domain's `expiresOn` is text and stays text; the expiry filter and `daysToExpiry` compute from the injected clock, never `current_date` and never `new Date()` without an argument.

## Trees and statistics

⚠️ **A tree is read one statement per level, never one per row.** `Domain.subdomains` loads the subdomains of the domain, then the services of **all** of them with one `IN` list (`servicesOfSubdomains`), and attaches them; `Subdomain.services` reads its own only when the subdomain carries none. A resolver that queries inside a `.map` over rows is the N+1 this avoids, and `in ()` with no id is not SQL: guard the empty list.

⚠️ **The statistics are raw SQL, aggregated in PostgreSQL** (`src/modules/stats/statements.mts`): `WithSchemaPlugin` does not reach a raw `sql` template, so every table is written `qpanel.<table>`; a count and a sum come back as text and the readers `Number()` them; money is whole cents, a price widened to `bigint` before it is multiplied (a monthly price near 2^31 times 12 does not fit an `integer`), answered as `Float`. The zero entries (every engine, every environment and shared) come from the database's enums (`enum_range`, `statements.mts`), never from a list in Node: a new engine or environment is a migration and the SDL. A `LEFT JOIN` keeps an empty registrar; a figure that counts through the links uses `count(distinct …)`. The age of a password is `secret.value_changed_at` (qpanel-db-setup 0.2.0), never `updated_at`, which a master-key re-wrap bumps on every row: `src/modules/secret/store.mts` writes it on a create and on a change of a value, and nothing else may. Its integration test holds `STATS_LOCK_KEY`, names every row `test-stats-…`, and runs the service with a clock in the year 1000: do not give it another name or date.

## Knocking a server

⚠️ **`knockServer` opens connections to a stored address: nothing of the request but the server and which sequence.** No host, port, pause or timeout argument, ever. What `dns` and `net` throw names the address, so `knockSender.mts` turns it into `false` and nothing is reported. Each TCP attempt is dropped under the 1 s after which Linux sends a SYN again (a repeated SYN could break a knock daemon's sequence), and the bound on a call is by construction (`knockDurationMs`), checked before anything is sent: a change of either number changes the other. Tests knock a listener of their own on 127.0.0.1 and no other host; a failure the loopback cannot make comes from fake wires (`KnockWires`).

## Secrets

⚠️ **Plaintext secrets exist only in `src/modules/secret/`**, and only `revealSecret` returns one (semgrep rule `qpanel-decrypt-only-in-secret-module`). The master key ring is read once at boot (`QPANEL_MASTER_KEY_PATH`); the service refuses to start without it, with a fixed message that quotes neither the path nor the file.

## Running the sources and the tests

⚠️ **The `.mts` sources run as they are** (Node type stripping): imports end in `.mts`, `erasableSyntaxOnly` bans `enum`, namespaces and parameter properties, type-only imports are `import type`. Vitest runs them through Vite, which hides a mistake Node would not, and no test loads `src/index.mts` with its real imports: start the service once by hand after changing an import.

⚠️ **`src/index.mts` and `scripts/mutation-infra-check.mjs` are covered and mutated like the rest** (the script is covered only: `scripts/` is not in Stryker's `mutate`; parent ADR-094). Their tests import them in process after `vi.resetModules()`, with what they wire replaced by `vi.mock`: a child process adds no v8 coverage and runs no mutant. Spy `process.on`, `process.once` and `process.exit` there, or a handler of the service stays on the vitest worker.

⚠️ **`graphql` has two copies under test.** `graphql` 17 has a `development` export condition: Vite takes that build, Node (what Apollo and graphql-tools use) takes the other. A `GraphQLError` or `graphql()` imported in a test is not `instanceof` Apollo's: use `test/support/graphql.mts`. The service imports `graphql` for types only.

⚠️ **Integration tests**: Redis only as `qpanel_dev` under `qpanel_dev:test:<run id>:` (the helper refuses anything else and deletes exactly the keys it saw: the ACL has no `SCAN`); PostgreSQL only as `qpanel_test_app` on `qpanel_test`, never DDL, never a migrator. Stryker runs these suites once per mutant: a unique run id per file, explicit cleanup, tolerate leftovers.

⚠️ **A linked worktree needs no env file of its own** (parent ADR-029): when it has no `.env`, the hooks and the tests read the one of this repo's main working tree (`.githooks/env-file.sh`, `test/support/borrowedEnv.mts`). Nothing is copied, and a file in the worktree wins. Running the service by hand is not covered: it reads only the files at and above the checkout.

## Mutation gate

⚠️ **Never lower a threshold** in `vitest.config.mts` or `stryker.config.mjs`, never exclude a file, never write `ignoreStatic`. To reproduce a survivor, apply the mutant to the source by hand and run `yarn test`. An equivalent mutant gets `// Stryker disable next-line <Mutator>: <why>` with the argument next to it, or better, code restructured so the mutant does not exist.

⚠️ **A mutation score is only as good as the datastores under it** (README, "Mutation gate"). A test that fails because PostgreSQL refused a connection or cancelled a statement counts as a kill. `stryker.config.mjs` bounds the workers by the app role's 40 connections (the worker count is worked out there, one number for a workstation and one for CI), from 8 per worker: the pool of `DATABASE_POOL_SIZE` 5, the test file's 2 and one lock, with the integration files run one at a time. Redo the arithmetic when a pool grows, a test opens one more or files run in parallel, and never raise a number because "it still scores 100". `scripts/mutation-infra-check.mjs` fails the gate on such a death: never delete a pattern from `scripts/mutation-infra.mjs` to get a release through. Mutation runs in CI on a `v*` tag only (owner, 2026-12-22), so a survivor shows at the release, not at the push. The connection that takes an advisory lock alone has `statement_timeout = 0`; a hook that takes a lock is given `LOCK_HOOK_MS`.

## Domain reminders

⚠️ **A reminder is recorded only after its mail was accepted, and the command reads every domain.** `sendDomainReminders` (`src/reminders/`) writes `domain_reminder` after the send, never before: a crash in between repeats a mail, the other order loses one. Its integration test runs with the clock in the year 1100, under the admin lock, because a domain of any other test would otherwise be in the list. The command prints counts and codes only: no domain name and no address reaches the journal.

## qpanel-common

⚠️ **`qpanel-common` reaches this repo only by being published.** Never `yarn link`, `file:` or `portal:`. A missing helper is implemented locally and marked `// TODO(common):`. The email and password rules (`auth/credentials`) and `RATE_LIMITS.passwordChange` are qpanel-common's since 0.3.0: change them there, never here.

## Dependencies

- ⚠️ **`yarn install` warns that `@apollo/server` 6 is outside `@as-integrations/koa` 3.0.0's peer range (`^5`).** The integration calls nothing that changed: the unit suite drives every request through it (methods, body limit, CSRF, error shapes, introspection), so keep those tests when either is bumped. Replace it by an adapter over `executeHTTPGraphQLRequest` only if one of them fails.
- ⚠️ **`yarn install` warns that `@node-rs/bcrypt` 2 is outside `@axiumine/koa-utils`' peer range (`<2`).** The service imports none of koa-utils' password helpers, which call bcrypt 1's positional API and throw `TypeError` on 2: hash only through `src/modules/account/passwords.mts`.
