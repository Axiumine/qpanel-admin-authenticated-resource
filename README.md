# qpanel-admin-authenticated-resource

[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/Axiumine/qpanel-admin-authenticated-resource/badge)](https://scorecard.dev/viewer/?uri=github.com/Axiumine/qpanel-admin-authenticated-resource)
[![OpenSSF Best Practices of qPanel](https://www.bestpractices.dev/projects/17444/badge)](https://www.bestpractices.dev/projects/17444)

qPanel's domain service: **every domain query and mutation** (clients, domains, datacenters, secrets, statistics) behind one
authenticated GraphQL endpoint, plus a health endpoint. Port **4143**. Koa 3 + Apollo Server 6 over PostgreSQL (Kysely, through
`@axiumine/qpanel-common`) and the Redis cluster. One tier, one admin, no roles (ADR-004, ADR-008).

> **Status:** the wiring, the auth middleware, the error model, the health endpoint, the account operations (`session`, `me`, `changePassword`,
> `requestEmailChange`) and the registrar, client, domain, subdomain, service, datacenter, server, SSH access, system user, database instance, management account, application database, secret and audit log modules (below) are in, `revealSecret` included. Statistics do not exist yet. The
> authorization service (4142) mints the tokens; this service only reads them.

| Endpoint | What |
|---|---|
| `POST /admin-authenticated-resource` | GraphQL. Every operation needs `Authorization: Bearer access:<uuid>`. nginx maps the SPA's path onto this one (Phase 11) |
| `GET /health` | Unauthenticated, outside GraphQL: Redis `PING` and PostgreSQL `SELECT 1` as the app role |

## Layout

```text
src/
  index.mts              process entry: env files, main(), signal handlers (wiring only)
  cli/                   domainReminders.mts, the entry of the reminder command
  reminders/             the domain expiry reminder: what is due, the run, the command
  main.mts               config + startServer, or one fixed line saying why not
  server.mts             boot order, port binding, stop()
  boot.mts               BootError and describeBootFailure (the one line a failed boot prints)
  config.mts             readConfig: the environment, names only in errors
  env.mts                env file loading for local runs (never overrides an exported value)
  datastores.mts         Redis (koa-utils' client) and PostgreSQL (qpanel-common's factory), open and close
  context.mts            AppDeps (what the service holds), RequestContext (what a resolver receives)
  app.mts                the Koa app and the Apollo server
  auth/                  parseBearer, authenticate, the Koa middleware
  errors/                codes (the contract), AppError, classify, format (Apollo formatError), handler (Koa), report, sentry (start and flush)
  audit/                 writeAuditEvent: one append-only `audit_event` row, inside the caller's transaction when it has one
  health/health.mts      checkHealth and the /health middleware
  http/graphqlRoute.mts  POST-only route: method check, auth, JSON body, Apollo, and buildContext
  graphql/               GraphQLModule, the base root types and the enums every module shares (`SortDirection`, `Environment`, `InvoiceFrequency`), buildSchema, MODULES (the registry)
  input/                 what every module reads its arguments with: text (trim, blank is null, caps, no NUL), ids (a UUID or NOT_FOUND / BAD_USER_INPUT), IBAN,
                         DNS names (IDN, FQDN), calendar dates and the clock's dates, billing (price, payment terms)
  lists/                 what every list shares: paging (limit 1-100, offset), the escaped ILIKE pattern, the `sort` argument
  modules/<domain>/      one folder per domain: typeDefs.mts, resolvers.mts, index.mts   (today: session, account, registrar, client, domain, subdomain, service, serviceCredential, datacenter, server, isoImage, gpu, ssh, systemUser, dbInstance, dbAccount, appDatabase, secret, audit, stats)
test/
  unit/                  the whole Koa + Apollo stack over small fakes of Redis and PostgreSQL, on an ephemeral port
  integration/           the real service against `qpanel_test` and the Redis cluster
  support/               fakes, the Redis test run, the live service helper, throwaway master key files
```

## Adding a domain module

A module is a folder under `src/modules/` and one line in `src/graphql/modules.mts`. Take `src/modules/session/` as the model.

1. **`typeDefs.mts`**: SDL as a string. Declare the module's types and **extend** the roots: `extend type Query { clients: [Client!]! }`,
   `extend type Mutation { createClient(...): Client! }`. Never `type Query` or `type Mutation`: the base schema owns them
   (`src/graphql/base.mts`). An object type with no fields does not validate, so a schema built from modules that add no mutation
   is invalid: the `account` module's `changePassword` is the one that makes `Mutation` valid in production.
2. **`resolvers.mts`**: a graphql-tools resolver map. The third argument is a `RequestContext`:

   | Field | What |
   |---|---|
   | `session` | `{ adminId, claims, accessKey }` of the authenticated request. Never undefined: an unauthenticated request never reaches a resolver |
   | `db` | `Kysely<Database>` as the app role (snake_case in SQL, camelCase in TypeScript) |
   | `redis`, `keys` | the Redis client and the keyspace. **Every key comes from `keys`**; never build one by hand. One command, one key: no `DEL a b`, no `MULTI`, no Lua (CROSSSLOT) |
   | `masterKeyRing` | the master key ring, loaded at boot. Only the secret module uses it |
   | `now` | the clock. Never `Date.now()` in a resolver |
   | `passwords` | the bcrypt hasher (`hash`, `verify`): 14 rounds in production, 4 in the tests |
   | `client` | `{ ip, userAgent }` of the caller, as an `audit_event` row keeps them (`ip` is `null` when it is not an address) |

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
| `changePassword(currentPassword, newPassword) { endedSessions signedOut }` | `account` | below |
| `requestEmailChange(newEmail, currentPassword)` | `account` | below; answers `true` |
| `registrars`, `registrar`, `createRegistrar`, `updateRegistrar`, `deleteRegistrar` | `registrar` | [Registrars and clients](#registrars-and-clients) |
| `clients`, `client`, `createClient`, `updateClient`, `archiveClient`, `unarchiveClient`, `deleteClient`, `addClientNote`, `updateClientNote`, `deleteClientNote` | `client` | [Registrars and clients](#registrars-and-clients) |
| `domains`, `domain`, `createDomain`, `updateDomain`, `createLanDomain`, `updateLanDomain`, `deleteDomain`, `Client.domains` | `domain` | [Domains](#domains) |
| `createSubdomain`, `updateSubdomain`, `deleteSubdomain`, `Domain.subdomains` | `subdomain` | [Subdomains and services](#subdomains-and-services) |
| `createService`, `updateService`, `deleteService`, `Subdomain.services` | `service` | [Subdomains and services](#subdomains-and-services) |
| `createServiceCredential`, `updateServiceCredential`, `deleteServiceCredential`, `Service.credentials` | `serviceCredential` | [Service credentials](#service-credentials) |
| `datacenterProviders`, `datacenterProvider`, `createDatacenterProvider`, `updateDatacenterProvider`, `deleteDatacenterProvider` | `datacenterProvider` | [Datacenters, database instances and accounts](#datacenters-database-instances-and-accounts) |
| `datacenters`, `datacenter`, `datacenterMap`, `geoRegionSearch`, `createDatacenter`, `updateDatacenter`, `deleteDatacenter`, `saveDatacenterMapView`, `saveDatacenterDetailMapView` | `datacenter` | [Datacenters, database instances and accounts](#datacenters-database-instances-and-accounts) |
| `servers`, `server`, `createServer`, `updateServer`, `deleteServer`, `Server.disks`, `Server.raidGroups`, `Server.gpus`, `Server.isoImage`, `Server.publicReverseDns` | `server` | [Datacenters, database instances and accounts](#datacenters-database-instances-and-accounts) |
| `isoImages`, `isoImage`, `createIsoImage`, `updateIsoImage`, `deleteIsoImage` | `isoImage` | [Datacenters, database instances and accounts](#datacenters-database-instances-and-accounts) |
| `gpus`, `createGpu`, `updateGpu`, `deleteGpu` | `gpu` | [Datacenters, database instances and accounts](#datacenters-database-instances-and-accounts) |
| `dbInstances`, `dbInstance`, `createDbInstance`, `updateDbInstance`, `deleteDbInstance`, `DbInstance.accounts`, `DbInstance.appDatabases` | `dbInstance` | [Datacenters, database instances and accounts](#datacenters-database-instances-and-accounts) |
| `dbAccount`, `createDbAccount`, `updateDbAccount`, `deleteDbAccount`, `DbAccount.instance` | `dbAccount` | [Datacenters, database instances and accounts](#datacenters-database-instances-and-accounts) |
| `appDatabaseUser`, `createAppDatabase`, `updateAppDatabase`, `deleteAppDatabase`, `createAppDatabaseUser`, `updateAppDatabaseUser`, `deleteAppDatabaseUser`, `linkSubdomainDatabaseUser`, `unlinkSubdomainDatabaseUser`, `AppDatabase.users`, `AppDatabase.instance`, `AppDatabase.subdomains`, `AppDatabaseUser.appDatabase`, `AppDatabaseUser.subdomains`, `Subdomain.databaseUsers` | `appDatabase` | [Application databases, their users and the connection data](#application-databases-their-users-and-the-connection-data) |
| `sshJumpUsers`, `sshIdentities`, `sshIdentity`, the SSH mutations, `Server.sshEndpoint`, `sshUsers`, `sshAddresses`, `sshHostKeys` | `ssh` | [SSH access](#ssh-access) |
| `createSystemUser`, `updateSystemUser`, `deleteSystemUser`, `Server.systemUsers` | `systemUser` | [System users](#system-users) |
| `revealSecret(id)` | `secret` | [Secrets and `revealSecret`](#secrets-and-revealsecret) |
| `auditEvents`, `auditActions` | `audit` | [Audit trail](#audit-trail) |
| `globalStats`, `clientStats(id)`, `engineStats(engine)` | `stats` | [Statistics](#statistics) |
| `pageNote`, `savePageNote` | `pageNote` | [Page notes](#page-notes) |

### `changePassword`

In this order, cheapest and least revealing first (`src/modules/account/changePassword.mts`):

1. the session must carry an email claim (`UNAUTHENTICATED` otherwise), then the rate limit: **10 attempts per admin per hour**, counted before the
   password is looked at (`RATE_LIMITED`; a refused caller costs one `INCR` and no bcrypt);
2. the policy on the new password, against the session's email (`WEAK_PASSWORD`: at least 12 characters, at most 72 bytes, three of the four character
   classes, not the name part of the email). The error carries the code and nothing else: the SPA checks the same policy before it sends, and says its own words;
3. the current password against the `admin` row, one bcrypt comparison. A wrong one is audited (`password_change_refused`) and answers `INVALID_PASSWORD`;
4. one bcrypt hash at 14 rounds, outside any transaction;
5. **one transaction**: `LOCK TABLE qpanel.admin IN ACCESS EXCLUSIVE MODE`, `UPDATE admin SET password_hash, password_changed_at = now()`, then every other session ends (`revokeOtherSessions`, which spares the login
   family the access hash names), then the `password_changed` audit row. It commits only once the other sessions are gone, so a password that changed never
   leaves an old session alive; a failure of the revocation or of the audit write rolls the row back. The `UPDATE` matches the row **only while it still holds the
   hash step 3 checked**: of two changes that both passed the check, the second one is refused (`INVALID_PASSWORD`, audited `password_change_refused` with the
   reason `password_changed_meanwhile`), writes nothing and ends no session;
6. **after the commit, the same revocation once more**, for what was opened while step 5 ran. The password is changed by then, so a failure of this round
   is reported to the log and the answer is still the change.

**What runs at the same time** (parent ADR-031 left both open):

- **A login with the old password.** The table lock holds back even a plain `SELECT`. A login stores its session and then reads the row again (qpanel-public-authorization):
  either it read before the lock, and the revocation of step 5 ends the session, or it waits for the commit, finds another password and ends the session itself. So no
  session of the old password survives, also when step 6 fails. The price: a login, a refresh and `setupStatus` wait while a change is in step 5 (milliseconds; the app
  role's `statement_timeout` bounds it).
- **"Sign out everywhere", or a logout.** The last thing before the commit looks whether the caller's access session still exists. When it does not, the transaction rolls
  back and the answer is `UNAUTHENTICATED`: the SPA answers it by refreshing, which a signed-out session cannot, and an access token a refresh merely replaced meanwhile
  gets its change on the second try. What is left is the commit itself.

The caller stays signed in on this device. An access hash minted before `familyId` existed (qpanel-common 0.1.0, at most 90 minutes ago) cannot name a family to
spare: `revokeAllSessions` runs, the caller's session ends too, and the answer says `signedOut: true`. `endedSessions` is the number of other sessions it ended
(every session, in that case) in both rounds; the audit row counts the first.

### `requestEmailChange`

Starts an email change (ADR-009). In this order, cheapest and least revealing first (`src/modules/account/requestEmailChange.mts`):

1. the session must carry an email claim (`UNAUTHENTICATED` otherwise), then the rate limit, qpanel-common's `RATE_LIMITS.emailChange`: **5 requests per admin
   per hour** (`RATE_LIMITED`; every request sends two mails);
2. the new address in the `admin` table's normal form (trimmed, lower-cased, one `@`). Anything else, and the address the admin already has, is `BAD_USER_INPUT`;
3. the current password against the `admin` row (`INVALID_PASSWORD`, audited as `email_change_refused`), the same check `changePassword` makes;
4. mail must be set up, else `MAIL_UNAVAILABLE` (503). This comes **after** the password check, so a stranger learns nothing about the server;
5. the `email_change_requested` audit row, **before** anything leaves the server: a request that cannot be written down sends no mail and stores no token;
6. the pending change (`issueEmailChangeToken`: a row of the `email_change` table in PostgreSQL, never a Redis record, holding the
   digest of 32 random bytes for 24 hours, the new address, and the address, `password_changed_at` and `updated_at` of the `admin`
   row step 3 read: the change applies only while the row still says so, and a password change or another email change ends it).
   There is one pending change at most: a newer request replaces it, and the older link stops working. Then the notice to the
   **old** address (the row's; no link: it confirms nothing), and only then the link
   `<APP_DOMAIN origin>/confirm-email?token=<token>` to the **new** one. If either mail is refused, the pending change is deleted and
   the answer is `MAIL_FAILED` (502): a link nobody received must not stay valid. The audit row stays: the request was made.

Nothing changes in the `admin` row. The address changes when the link is opened (`confirmEmailChange` in qpanel-public-authorization), and every session then
ends. ⚠️ The token goes into the link and nowhere else: not into the audit row, a log, an error or the answer. Mail failures are reported as SocketLabs' result
name (`MailSendError`, one fixed message), never a recipient, a receipt or the raw rejection (`createMailSender` passes no `onError`).

### Mail

Mail is optional. `SOCKETLABS_SERVER_ID`, `SOCKETLABS_SERVER_APIKEY` and `EMAIL_FROM` all set turns it on, and then `APP_DOMAIN` must be an http or https URL;
`PLATFORM_NAME` defaults to `qPanel`. A half-set configuration with a bad value fails at boot, naming the variable and never the value. With any of the first
three empty the service starts and `main` logs once that mail is not set up. The sender is `createSocketLabsSender` of `@axiumine/koa-utils` (a `fetch` to the
SocketLabs Injection API, no environment read, never `SocketLabsLib`). Tests inject the send function (`startServer`'s `sendMail` option); none reaches SocketLabs.

## Sorting

Every paged list (`registrars`, `clients`, `domains`, `datacenters`, `servers`, `dbInstances`, `auditEvents`) takes `sort: [XSort!]`, a list of `{ field, direction = ASC }` read in
one place (`readSort` and `orderBySort`, `src/lists/lists.mts`):

- The entries **apply in order**: the second decides between the rows the first calls equal, and so on. A field named twice is `BAD_USER_INPUT`, before any statement.
  An absent, `null` or empty list is the list's default order. (GraphQL takes a single entry outside a list as a list of one; a variable must be declared `[XSort!]`.)
- `field` is a GraphQL enum of the module, mapped to an SQL expression in code: **no column name ever comes from input**. Text sorts by its lower-case form, so the
  order does not depend on the database collation.
- A row with **no value comes last in either direction**, for every key.
- **Ties after the last key are broken by `id`, in the direction of the last key**, so a page never repeats or skips a row (uuidv7 ids are time-ordered).
- A new sortable column is a value of the module's enum, an entry of its `SORTS` and, in the SPA, the same value.

## Filtering

The same lists take `filter: XFilter` (`auditEvents` has the fields in its `AuditEventFilter`), one field per column of the SPA's table, read in one place
(`narrowByFilter` and the helpers beside it, `src/lists/lists.mts`; [ADR-088](../../docs/adr/ADR-088-every-table-column-is-sorted-and-filtered.md)):

- Every field given narrows the list, and **all of them apply together** with `search` and the list's other arguments. An absent, `null` or blank one narrows nothing.
- A **text** matches anywhere in the value, ignoring case (`%` and `_` match themselves, 200 characters at most); an **enum** or a **boolean** matches exactly.
- A **date** is a `DayRange { from, to }` of UTC days, both included; a text that is no calendar date is `BAD_USER_INPUT`. A **number** is an `IntRange { min, max }`,
  both included, and a row with no value is outside every range. A reversed range keeps nothing.
- Every value is a parameter and **no condition is ever on a secret**: of a password, only whether there is one.
- A new filterable column is a field of the module's `XFilter` input, an entry of its `FILTERS` and, in the SPA, the same name.

## Registrars and clients

Every operation needs the session, like every operation of this service, and writes **no audit row** (the audit trail is for security events: login, secret
reveal, password and email changes). The SDL is the contract: the SPA keeps a copy in `qpanel-admin/schema/` (`src/modules/registrar/typeDefs.mts`,
`src/modules/client/typeDefs.mts`, `SortDirection` in `src/graphql/base.mts`).

**Lists** (`registrars`, `clients`; the next domains copy the shape) take `search: String`, `sort: [{ field, direction }]`, `limit: Int = 25` (1 to 100, else
`BAD_USER_INPUT`) and `offset: Int = 0`, and answer `{ items, total }`.

- `search` is trimmed (at most 200 characters) and matched anywhere in the module's text columns with `ILIKE`, ignoring case. `%`, `_` and `\` in it are escaped
  (`src/lists/lists.mts`), so they match themselves. A blank search is no search. Registrars search `name` and `websiteUrl`; clients search `legalName`,
  `tradingName`, `vatNumber`, `taxCode`, `city`, `email`, `pec`, `contactName` and `contactEmail`.
- `sort` orders a list by any of its columns, several at once: see [Sorting](#sorting). `RegistrarSortField`: `NAME`, `WEBSITE_URL`, `CREATED_AT`, `UPDATED_AT`;
  `ClientSortField`: `LEGAL_NAME`, `TRADING_NAME`, `CITY`, `EMAIL`, `STATUS` (ascending: the active clients before the archived ones), `CREATED_AT`, `UPDATED_AT`.
  Without a sort: `NAME ASC` and `LEGAL_NAME ASC`. `total` counts every match, not the page.
- `clients` leaves archived clients out unless `includeArchived: true`, in the page and in the total.

**Updates are patches**: in `updateRegistrar` and `updateClient` a field the input does not name stays as it is, `null` or a blank text clears an optional field, and
`name` / `legalName` cannot be cleared (`BAD_USER_INPUT`). An update that names nothing is valid and still moves `updated_at`.

**Text** is trimmed, a blank one is `null`, and each field has a cap (UTF-16 characters, as the SPA's zod counts them); a NUL character is refused (PostgreSQL would). The
caps are in `CLIENT_FIELDS` (`src/modules/client/fields.mts`) and `REGISTRAR_*` (`src/modules/registrar/input.mts`): `legalName` 200, `tradingName` 200, `vatNumber` 32,
`taxCode` 32, `addressLine` 200, `postalCode` 20, `city` 100, `province` 100, `phone` 40, `sdiCode` 16, the same for the `billing*` address, `contactName` 200,
`contactPhone` 40; registrar `name` 100, `websiteUrl` 2048; client note `body` 10000 (trimmed, at least 1). The Italian codes (`vatNumber`, `taxCode`, `sdiCode`) are free text:
a foreign client has none, so no checksum is asked.

- `email`, `pec`, `billingEmail`, `contactEmail`: trimmed, lower case, one `@`, a dot in the domain, at most 254 characters (`normalizeEmail`, shared with the account module).
- `countryCode`, `billingCountryCode`: two letters, stored in upper case. Whether the code is assigned is not checked.
- `iban`: spaces removed, upper case, the ISO 13616 shape and the ISO 7064 mod-97 check (`src/input/iban.mts`). The length of each country's IBAN is not checked.
- `websiteUrl` of a registrar: an absolute `http` or `https` address (the SPA renders it as a link, and a `javascript:` address in a link is a script), kept as typed.
- Every id is a UUID. A text that is not one names no row: `NOT_FOUND`.

**Registrar icon.** This API takes JSON only (Apollo's `csrfPrevention`, no multipart), so `createRegistrar` and `updateRegistrar` take `icon: { mime, base64 }`: `mime` is
`image/png`, `image/jpeg`, `image/webp` or `image/svg+xml`; `base64` is the file in strict standard base64 (the canonical encoding only: no whitespace, no URL-safe alphabet, no missing or
surplus padding); the decoded file is at most 128 KB; and **its content must be the format `mime` declares** (PNG signature, JPEG `FF D8 FF`, WebP `RIFF....WEBP`, an `<svg>` root
element). ⚠️ An SVG can carry script and is stored as sent: a client draws it through an `<img>` only (parent ADR-105).
Anything else is `BAD_USER_INPUT` (`src/modules/registrar/icon.mts`). On a create, an absent or `null` icon means none; on an update, **absent leaves the icon alone, `null`
removes it**. The registrar answers `iconDataUrl` (`data:<mime>;base64,...`, `null` without an icon) for an `<img>`. ⚠️ **Phase 11 (nginx): the CSP needs `img-src 'self' data:`**
or the icons do not render. The request body limit is 256 KB (`BODY_LIMIT`) for the icon's sake: 128 KB of file is about 171 KB of base64.

**Clients.** `client(id)` answers the client, archived or not, and its `notes` (newest first, ties by `id`): `Client.notes` is a field resolver, so a list that does not ask for notes
reads none. `archiveClient` sets `archivedAt` and keeps the date of the first archiving when called again; `unarchiveClient` clears it. `deleteClient` deletes the client and its
notes, unless a domain still names it: `CONFLICT`, and the SPA then offers the archive. `addClientNote` inserts from a `SELECT` of the client in one statement, so a client that does
not exist is `NOT_FOUND` without a race.

**Errors** are the codes of the table below, and nothing else. The one place that reads a PostgreSQL error is `classifyError` (`src/errors/classify.mts`), by SQLSTATE: `23505`
(unique: the registrar name is taken), `23503` and `23001` (a row still referenced: PostgreSQL raises `23001` for `ON DELETE RESTRICT`, which is what `domain.id_registrar` and
`domain.id_client` use) are `CONFLICT`; `23514` (check) and `22001` (too long) are `BAD_USER_INPUT`. The modules validate first, so these only fire for what their own rules let
through. A resolver never looks at a driver error, and none of its text reaches the client or the log.

## Domains

The same rules as the registrars and clients above (session, no audit row, lists, patches, trimmed text, the error codes). The SDL: `src/modules/domain/typeDefs.mts`, and the shared enums
`Environment`, `InvoiceFrequency` and `DomainKind` in `src/graphql/base.mts`.

**Names.** `createDomain` and `updateDomain` take a U-label or an A-label (`müller.de`, `xn--mller-kva.de`). `src/input/dns.mts` stores the **A-label, lower case** (the column is `citext` with a lower-case
`CHECK`) and the answer carries both: `name` (A-label) and `unicodeName`. What is refused as `BAD_USER_INPUT`: fewer than two labels; a label that is empty, over 63 characters, starts or ends with a hyphen
or holds anything but letters, digits and hyphens (an underscore, a `*`); an `xn--` label that is not punycode; a name over 253 characters; a last label that is all digits (which also keeps `1.2.3.4` and `127.1`
out); any character that is not a letter, a digit, a combining mark, `.` or `-`. One final dot is accepted and dropped. ⚠️ The check on the characters runs **before** `domainToASCII`, which is the URL host parser:
left alone it would decode `%41`, drop a soft hyphen and cut `a/b.com` to `a`. A duplicate name, in any case and either form, is the unique violation: `CONFLICT`.

**Fields.** `idRegistrar` and `idClient` (UUIDs of rows that must exist, else `BAD_USER_INPUT`; the client must **not be archived** on create, and on an update only when the domain moves to it: a domain of an
archived client stays editable, and an update that names the holder it already has is not a move). `expiresOn` is a real calendar date `YYYY-MM-DD` from year 1000, kept as text end to end (qpanel-common types
a `date` column as `string`; it never becomes a `Date` that a time zone could shift). `priceCents` is the amount of **each invoice** in euro cents, at least 0; `invoiceFrequency` (`MONTHLY`, `QUARTERLY`,
`SEMIANNUAL`, `ANNUAL`, `ONE_OFF`; default `ANNUAL`); `paymentTermsDays` 0 to 365 (default 30); `autoRenew` (default false); `notes` (at most 10000, blank is `null`). EUR is the only currency (ADR-019): there is
no `currency`. A field the column requires takes no `null` (`BAD_USER_INPUT`), `notes` apart; a field left out of an update stays as it is.

**Enums.** GraphQL shows the database enums in upper case (`ONE_OFF`, `STAGING`); resolvers read and answer what the database stores (`one_off`, `staging`). `src/graphql/enums.mts` builds the mapping from
qpanel-common's `ENVIRONMENTS`, `INVOICE_FREQUENCIES` and `DOMAIN_KINDS`, and the SDL in `base.mts` lists the same values: the schema refuses a mapping the SDL lacks, and a test compares both.

**Reading.** Every `Domain` carries `registrarName` and `clientName` (a join, so a list needs no second query) and `daysToExpiry`: whole days from today to `expiresOn`, negative once it has expired. ⚠️ **Today
is the UTC date of the injected clock** (`ctx.now()`): no `current_date` in SQL and no global clock in a resolver (`src/input/date.mts`). `domains(...)` takes the arguments of every list and three filters:
`idClient`, `idRegistrar` and `expiringWithinDays` (0 to 3650): `expires_on <= today + n`, **the domains that have already expired included**. A list with `expiringWithinDays` and no `sort` is ordered
`EXPIRES_ON ASC` (the soonest first); otherwise the default is `NAME ASC`. Sort fields ([Sorting](#sorting)): `NAME`, `REGISTRAR_NAME`, `CLIENT_NAME` (the row's `registrarName` and `clientName`, the client's legal name), `EXPIRES_ON`, `PRICE_CENTS`, `CREATED_AT`, `UPDATED_AT`. `search` matches the A-label name; a search text with a
non-ASCII character is converted first when it converts (`müller.de` finds `xn--mller-kva.de`; `müller` finds the label `xn--mller-kva`, which is as far as punycode lets a partial match go). `client(id)`
gains `domains`: the holder's domains by name, a field resolver, read only when asked for.

**LAN websites** (parent ADR-111). A domain of `kind` `LAN` is a website on the owner's own network. `createLanDomain` and `updateLanDomain` take a `name` (the rules
above, unique among domains of both kinds), an optional `idClient` (`null` takes it away) and `notes`; it has no registrar, expiry date, price, invoicing or auto renewal, and
those fields answer `null`. `updateDomain` answers `NOT_FOUND` for it, as `updateLanDomain` does for a public domain; the kind never changes. `domains` answers one kind,
`PUBLIC` unless `kind: LAN` is asked, so the list, its export and the expiry filter never hold one; `client.domains` holds both. It takes subdomains, services and database
links like any domain, but a service of one takes **no price** (`BAD_USER_INPUT`). The statistics leave it out of the domain counts, the expiry windows, the next expiry and
all money, and count its subdomains, services and databases with the others. No reminder is mailed for it.

`deleteDomain` deletes the domain and, by `ON DELETE CASCADE`, its subdomains, their services and their database links: the SPA confirms first. A registrar or a client that a domain still names cannot be deleted
(`CONFLICT`, Phase 6).

## Subdomains and services

The rules of [Domains](#domains) hold here too. The SDL: `src/modules/subdomain/typeDefs.mts`, `src/modules/service/typeDefs.mts`.

**The tree.** `domain(id)` answers `subdomains` (by label), each with its `services` (by name, case-insensitive): **one statement per level**, so a domain costs at most five statements however many subdomains and services it has
(the domain, its subdomains, the services of all of them with one `IN` list, then, with one more each, the servers those name, skipped when none names a server, and the credentials of those services, skipped when there is no service). `Domain.subdomains` is a field resolver, read only when the query asks for it, and it carries the services, their servers and their credentials with it;
`Subdomain.services` reads its own only for a subdomain that did not come out of a tree (a mutation's answer). There is no `subdomain(id)` or `service(id)` query: the tree is how both are read.

**Subdomains.** `createSubdomain(input)`, `updateSubdomain(id, input)`, `deleteSubdomain(id)`. `label` is one or more DNS labels joined by dots (`staging`, `api.staging`), lower case,
each a valid label (1 to 63 letters, digits and hyphens, no hyphen at either end), and an IDN label is stored as its A-label (`müller` becomes `xn--mller-kva`). The label may also be `@`, alone: the domain itself, whose
`fqdn` and `unicodeFqdn` are the domain's name; a domain has at most one. The FQDN `label.domain` is at most 253 characters, which is why creating or relabelling reads the domain's name first. Every subdomain answers `fqdn` (A-labels, what DNS knows) and `unicodeFqdn`. `environment` is `DEVELOPMENT`, `TESTING`, `STAGING`, `PRODUCTION` or `null`
(no environment). A label already used under the domain, in any case, is `CONFLICT`. The domain of a new subdomain must exist: `NOT_FOUND` (it is the parent, as `addClientNote`'s client), and an update never moves a
subdomain to another domain. Deleting a subdomain deletes its services and its links to database users.

**Everything at once.** Besides `idDomain`, `label`, `environment` and `notes`, `createSubdomain` takes three lists, each of at most 50 entries, absent, `null` or empty for none (`src/modules/subdomain/contents.mts`):

- `services`: the fields of `createService` without `idSubdomain`, with its rules;
- `idAppDatabaseUsers`: existing application database users to link; an id named twice counts once;
- `newDatabaseUsers`: users to create and link. Each takes the fields of `createAppDatabaseUser` and **exactly one** of `idAppDatabase` (an existing database) and `newDatabase: { idDbInstance, name }` (a database made for
  it, with the rules of `createAppDatabase`). Engine rules, roles and the write-only password are those of [users](#application-databases-their-users-and-the-connection-data); the password goes through the secret module.

**All of it is one transaction**: a refusal of any entry leaves no subdomain, service, database, user, secret or link behind. Every field that can be checked without PostgreSQL is checked before the transaction opens. An
`idServer`, a user id, `idAppDatabase` or `idDbInstance` that names nothing is `BAD_USER_INPUT` (it is a reference inside an input), as are a database name or a host pattern the instance's engine does not accept; a name or
an endpoint already taken, by a stored row or by another entry of the same call, is `CONFLICT`. The code does not say which entry failed. Two new users cannot share one `newDatabase` (the second insert of its name is
`CONFLICT`): create the database with the first, and add the second user to it afterwards. `updateSubdomain` takes none of the three lists.

**Services.** `createService(input: { idSubdomain, name, port, idServer, host, url, version, repositoryUrl, priceCents, invoiceFrequency, paymentTermsDays, notes })`, `updateService(id, input)`, `deleteService(id)`. `name` is 1 to 100 characters, unique within
the subdomain (`CONFLICT`). `port` is 1 to 65535 or `null`.

**The software a service runs.** `url` (where it is reached), `version` and `repositoryUrl` (where its source is) are trimmed, blank or `null` for none, and checked with qpanel-common's `isServiceUrl`,
`isServiceVersion` and `isRepositoryUrl` (`catalogues/service`), which `qpanel-db-setup`'s checks take too: an `http` or `https` URL of at most 2048 characters with no user name or password; 1 to 100
characters with no control character; an `http` or `https` URL with no user name or password (a user name there is as often a token), an `ssh` URL with no password, or `git@host:path`. No answer says that
the address or the repository exists: the service never calls them.

**Where a service runs.** `idServer` names a [server](#datacenters-database-instances-and-accounts) (`BAD_USER_INPUT` for one that is not there) and `host` is the address the service listens on there: `localhost`, an IPv4
address or an IPv6 address, without brackets, a zone id or a netmask, stored and answered in canonical form (lower case, IPv6 zeros compressed; `normalizeAddress`, `src/input/dns.mts`); a blank one is `null`. **A host needs a
server**: `BAD_USER_INPUT`, which on an update that names only one of the two is the database's check (`service_host_needs_server`), so removing the server of a service that has a host takes `idServer: null` and `host: null`.
**(server, address, port) is unique** across all services when all three are set, with `localhost` counting as `127.0.0.1` (`service_id_server_host_port_unique`): `CONFLICT`. `Service.server` answers the server with its
datacenter name. **The three billing fields are one group** (ADR-019: `service_billing_all_or_none`): all `null`, a service that is not invoiced on its own, or all set
(`priceCents` at least 0, `invoiceFrequency`, `paymentTermsDays` 0 to 365). On a create, name none of them or all three. On an update, **name none and nothing changes; name any and the three are written together**, an
absent one counting as `null`, so `priceCents: null` alone clears the group, and a price with no frequency is `BAD_USER_INPUT` (never the database's check, which would be a masked failure). `notes` as for a domain.

### Service credentials

The ways into a service: a control panel, SFTP, FTP, an API key. SDL: `src/modules/serviceCredential/typeDefs.mts`.
`createServiceCredential(idService, input: { kind, label, url, username, secret, notes })`, `updateServiceCredential(id, input)`,
`deleteServiceCredential(id)`; `Service.credentials` lists them by label. `kind` is `CONTROL_PANEL`, `SFTP`, `FTP`, `API_KEY` or `OTHER`.
`label` is 1 to 100 characters, unique on its service (`CONFLICT`). `url` is an `http`, `https`, `ftp`, `ftps` or `sftp` address of at most
2048 characters with **no user or password in it** (`BAD_USER_INPUT`), so a password never lands in a column answered in clear.
`secret` is required on a create, never `null`, stored by `src/modules/secret/` under `service_credential.secret` and answered as
`secretId`. A deleted credential, service, subdomain or domain takes the secret with it.

## Datacenters, database instances and accounts

The rules of [Registrars and clients](#registrars-and-clients) hold here too (session, **no audit row** for the CRUD, lists, patches, trimmed text, the error codes). The SDL: `src/modules/datacenter/typeDefs.mts`, `src/modules/datacenterProvider/typeDefs.mts`, `src/modules/dbInstance/typeDefs.mts`, `src/modules/dbAccount/typeDefs.mts`; the shared enums `DbEngine` and `DbTopology` and the scalar `JSONObject` are in `src/graphql/base.mts`.

**Datacenters.** `datacenters(search, sort, limit, offset)`, `datacenter(id)`, `createDatacenter(input: { name, idDatacenterProvider, region, geoRegion, notes })`, `updateDatacenter(id, input)`, `deleteDatacenter(id)`. `name` is 1 to 100
characters and unique (`CONFLICT`); `idDatacenterProvider` names a datacenter provider (below) or is `null`, and one that does not exist is `BAD_USER_INPUT`; `region` is up to 100 characters, `notes` up to 10000; a blank text or `null` clears an optional field, and `name` cannot be cleared. `search` matches the
name, the provider's name, the region and the GEO Region's name; the sort fields ([Sorting](#sorting)) are `NAME`, `PROVIDER`, `REGION`, `GEO_REGION`, `CREATED_AT`, `UPDATED_AT` (default `NAME ASC`). A datacenter that still has a server, or a node of a database instance, cannot be deleted: `CONFLICT`
(`server.id_datacenter` and `db_instance_node.id_datacenter` are `ON DELETE RESTRICT`).

**Datacenter providers** (ADR-084), the list kept in the settings: `datacenterProviders(search, sort, limit, offset)`,
`datacenterProvider(id)`, `createDatacenterProvider(input: { name, websiteUrl, username, password, logo, color })`,
`updateDatacenterProvider(id, input)`, `deleteDatacenterProvider(id)`. Only `name` is required (1 to 100 characters, unique
ignoring case, `CONFLICT`); `websiteUrl` follows the rule of a registrar's, `username` is up to 128 characters. `password` is
write-only, as a management account's: stored under `datacenter_provider.password`, answered as `hasPassword` and `secretId`, and
shown by `revealSecret` alone. `logo` is as a registrar's icon (answered as `logoDataUrl`), and `color` is `#rrggbb` (kept in
lower case): the colour of the provider's datacenters on the map, answered as `providerColor` of `datacenterMap`'s locations. A
provider a datacenter names cannot be deleted (`CONFLICT`). `search` matches the name, the
website and the user name; the sort fields are `NAME`, `WEBSITE_URL`, `USERNAME`, `HAS_PASSWORD`, `CREATED_AT`, `UPDATED_AT` (default `NAME ASC`).

**GEO Region and the map.** `geoRegion: { name, latitude, longitude }` is a datacenter's place in the world (name up to 300 characters, latitude -90 to 90, longitude -180 to
180). A datacenter has a `region`, a `geoRegion` or both: a create with neither is `BAD_USER_INPUT`, and so is an update that would leave neither (the table's
`datacenter_region_required`). `geoRegionSearch(query)` asks OpenStreetMap's geocoder (Nominatim) for up to five places matching 1 to 200 characters, in English. Its usage policy
allows one request a second, so the search is limited to that for the whole panel (`RATE_LIMITED`) and the SPA searches on a button, never while typing. A failed search is
`GEOCODER_UNAVAILABLE`; the report holds a code, never the text searched. The service needs outbound HTTPS to `nominatim.openstreetmap.org`.
`datacenterMap` answers every datacenter with a GEO Region (with the names of its servers) and `view`, the centre and zoom the map was left at (`null` at first);
`saveDatacenterMapView(view: { latitude, longitude, zoom })` keeps it, one row for the admin (`datacenter_map_view`), zoom 0 to 19.
The map on one datacenter's page has a view of its own: `Datacenter.mapView` (`null` until moved) and
`saveDatacenterDetailMapView(id, view)` (`datacenter_detail_map_view`, `NOT_FOUND` for no such datacenter). The database drops it when the
datacenter's coordinates change.

**Servers.** The machines of a datacenter that services run on. `servers(idDatacenter, idDatacenterProvider, search, sort, limit, offset)`, `server(id)`, `createServer(input: { idDatacenter, name, notes, publicIpv4, publicIpv6, privateIpv4, privateIpv6, floatingIps })`, `updateServer(id, input)` (the same without `idDatacenter`),
`deleteServer(id)`; every server answers `datacenterName`, joined in. `name` is 1 to 100 characters, unique **within its datacenter**, ignoring case (`CONFLICT`); `notes` as everywhere, and `name` cannot be cleared. A server has five address lists, public and private by family
(`publicIpv4`, `publicIpv6`, `privateIpv4`, `privateIpv6`) and `floatingIps` of either family: 32 at most each, none twice in one list, stored canonical and in the order
given. Each is one host, but for `publicIpv6`, whose entries may carry a prefix length (`2001:db8::/64`, a /128 stored as the
address alone); a list in a patch replaces the whole list, and `null` or `[]` empties it. The datacenter of a new
server must exist (`NOT_FOUND`: it is the parent) and a server does not move to another one. `createdOn` (`YYYY-MM-DD`, optional on
both) is the day the server was bought: `createdAt` falls on it, UTC, at the time of day it had (now, for a new one); left out or
`null` changes nothing. `servers` is a datacenter's list (`idDatacenter`), a provider's list across its datacenters (`idDatacenterProvider`) and the picker of a service (with neither); an id that names nothing
answers an empty page. `search` matches the server's name and the datacenter's; the sort fields are `NAME`, `DATACENTER_NAME`, `ISO_IMAGE`, `CPU_COUNT`, `RAM_GB`, `DISK_GB`, `CREATED_AT`, `UPDATED_AT`, and the default is `DATACENTER_NAME ASC`, `NAME ASC`. A server a
service or a database node still runs on cannot be deleted, nor one that another server is reached through: `CONFLICT`. Its SSH data ([SSH access](#ssh-access)) and its system users ([System users](#system-users)) go with it. The SDL: `src/modules/server/typeDefs.mts`.
A server also takes its `model`, its CPU (`cpuKind` `VIRTUAL` or `PHYSICAL`, `cpuModel`, `cpuCount`, and for a physical one `cpuCores`
and `cpuThreads` of each socket), its disks' `model`, `nvmeGen` (NVMe only) and `sataSpeedMbps` (SATA only), and `networkCards`
(`ports`, `speedMbps`, `model`).

**Hardware, price and ISO image of a server.** All optional, on `createServer` and `updateServer`: `cpuCount` and `ramGb` (at least 1), `disks`
(up to 64 `{ sizeGb, technology: HDD | SATA | NVME }`, in order), `monthlyPriceCents` (at least 0, in hundredths of `monthlyPriceCurrency`: `EUR`,
the default, `USD`, `GBP` or `CHF`), `renewalMonths` (1, 2, 4, 6, 12, 24, 36 or 48) and `idIsoImage`.
`Server.nextRenewalOn` is the first renewal from today (UTC), a whole number of periods (at least one) after the day of purchase (`createdAt`), on the
last day of a month that has no such day; `null` until `renewalMonths` is known. On an update a field left out is unchanged and `null` clears it; `disks`, when given, replaces the whole list, in
one transaction with the server. An `idIsoImage` that names no image is `BAD_USER_INPUT`. `gpus` (up to 16 `{ idGpu, quantity }`, in order)
follows the rules of `disks`: a model named twice, a quantity outside 1 to 64 or an `idGpu` that names no model is `BAD_USER_INPUT`. It is answered as
`{ idGpu, name, quantity }`. `Server.disks`, `Server.raidGroups`, `Server.gpus` and `Server.isoImage` are read only when they are asked for.

**RAID groups.** `raidGroups` is a list of `{ kind: HARDWARE | SOFTWARE, level: RAID0 | RAID1 | RAID5 | RAID6 | RAID10 | RAID50 | RAID60,
disks }`, 16 at most with 64 disks among them, each group with at least the disks of its level (2, 2, 3, 4, 4, 6 and 8), else
`BAD_USER_INPUT`. `disks` is only the disks in no group. On an update each of the two lists is replaced apart from the other.

**Reverse DNS of a server.** `publicReverseDns` (`{ address, name }`), optional on `createServer` and `updateServer`: one name per public
address at most. `address` is one of `publicIpv4` or `publicIpv6` of the server as it is after the write, `name` a domain name (kept as its
A-labels, with no final dot), else `BAD_USER_INPUT`. When given, it replaces every name, in one transaction with the server; an address that
leaves its list loses its name (a database trigger). `Server.publicReverseDns` is read only when it is asked for.

**ISO images.** The list of the settings: `isoImages(search, sort, limit, offset)`, `isoImage(id)`, `createIsoImage(input: { name, image })`,
`updateIsoImage`, `deleteIsoImage`. `name` is 1 to 100 characters, unique ignoring case (`CONFLICT`); `image` follows the rules of a registrar's
icon ([Registrars and clients](#registrars-and-clients)) and is answered as `imageDataUrl`. An image a server names cannot be deleted
(`CONFLICT`).

**GPU models.** The list of the settings: `gpus(search, sort, limit, offset)`, `createGpu(input: { name })`, `updateGpu(id, input: { name })`,
`deleteGpu(id)`. `name` is 1 to 100 characters, unique ignoring case (`CONFLICT`). A model a server has cannot be deleted (`CONFLICT`).

**Database instances.** `dbInstances(search, sort, limit, offset, engine, environment, idDatacenter, idDatacenterProvider)`, `dbInstance(id)`, `createDbInstance(input)`, `updateDbInstance(id, input)`, `deleteDbInstance(id)`.
An instance is the row (`engine`, `name` unique, `version`, `topology`, `replicaSetName`, `environments`, `tls`, `srvHost`, `params`, `notes`) and its **nodes**: `nodes: [{ idServer, addresses: [{ host, port }], nodeRole }]`,
answered with `datacenterName` and `serverName` joined in and in the order the admin wrote them (`position`, the index in the list).

- **The engine does not change.** `DbInstanceUpdateInput` has no `engine`: an instance keeps it, because its accounts (a MongoDB `authDatabase`, a MySQL `hostPattern`) and its topology depend on it. A wrong engine is a delete and a create.
- **Engine and topology must make sense** (`TOPOLOGIES` in `src/modules/dbInstance/input.mts`): MongoDB `STANDALONE`, `REPLICA_SET`, `SHARDED`; Redis `STANDALONE`, `REPLICA_SET`, `CLUSTER`, `SENTINEL`; PostgreSQL and MySQL
  `STANDALONE`, `REPLICA_SET`, `CLUSTER`; Neo4j and Qdrant `STANDALONE`, `CLUSTER`. `replicaSetName` goes with a MongoDB `REPLICA_SET` (the set's name) or a Redis `SENTINEL` (the master's name) and with nothing else; `srvHost` goes with MongoDB and with no other
  engine. All three rules are `BAD_USER_INPUT`, and on an update they are checked against the instance **as it would be after the update** (the stored engine, and the new or the stored topology, replica set name and SRV
  host): moving a MongoDB replica set or a Redis Sentinel setup to another topology takes `replicaSetName: null` in the same call, and an instance of another engine that still has an SRV host stored takes `srvHost: null`.
- **A `STANDALONE` instance has exactly one node**, for every engine (`assertNodeCount`): any other number is `BAD_USER_INPUT`, on create and, judged on the instance as it would be after the update, on update. A change of
  the topology alone counts the stored nodes (inside the transaction, after the row lock), and `nodes` alone are judged against the stored topology. The database has no such constraint: a `STANDALONE` instance stored
  with several nodes refuses **every** update, a change of its name or notes too, until one call gives it one node or another topology.
- **An instance serves one or more environments** (parent ADR-033). `environments` has at least one of `DEVELOPMENT`, `TESTING`, `STAGING`, `PRODUCTION` and names none twice: an empty list or a repeated name is `BAD_USER_INPUT`
  (`readEnvironments`). Any order is taken; the enum's order is stored and answered. A create requires it; on an update an absent `environments` leaves the list alone, a present one **replaces** it, and `null` is `BAD_USER_INPUT`.
  An instance used by every environment names all four: there is no "no environment".
- **Nodes** are 1 to 50 (exactly 1 on `STANDALONE`). Each names the **server** it runs on (`idServer`, `BAD_USER_INPUT` when it names none) and is in that server's datacenter. `nodeRole` is free text up to 100. On create **and update** the
  list **replaces** the old one in the same transaction (the old rows are deleted, the new ones inserted, so their ids change); on an update an absent `nodes` leaves the list alone, and an empty or `null` one is `BAD_USER_INPUT`.
  A failure anywhere (a taken name, a server that is not there) rolls the whole update back, nodes included.
- **Addresses of a node.** `addresses` are up to 32 `{ host, port }`, none written twice, stored as written: a `null`, blank or absent part is the default. `host` is a host name (one or more labels) or an IP literal,
  lower-cased, up to 253 characters, with no scheme, port, path, user, bracket or zone id (`normalizeHost`, `src/input/dns.mts`); `port` 1 to 65535. A read fills the defaults in: the server's first private IPv4,
  public IPv4, private IPv6, public IPv6 or floating address, and the engine's port (26379 for a Redis node with the role `sentinel`), both from qpanel-common (`connection/defaults`), so a change of the server's
  address reaches the node. No list is one address with both defaults. A server with no address needs a `host` in every entry, and an entry (`BAD_USER_INPUT`); one that loses its last address later is reached by
  its name. The node's own `host` and `port` are those of the first address: what a connection uses. `customHost` and `customPort` answer what was written.
- **`params`** is the `JSONObject` scalar (a JSON object, as it comes in a variable or a literal and as it is answered). The module accepts a **flat** object only: keys `^[A-Za-z][A-Za-z0-9_]{0,63}$`, values strings, finite
  numbers or booleans, at most 4096 bytes as JSON text; a string with a NUL or a lone surrogate is refused (`jsonb` would). `params` is stored and answered as it is: never put a password or a key in it, those are the management accounts' and are encrypted. `null`, an array or a nested value is `BAD_USER_INPUT`. An update **replaces** the object (`{}` clears it).
  `tls` and `params` take no `null`; `version` (50), `replicaSetName` (100), `srvHost` (a host) and `notes` clear with `null` or a blank text.
- **Lists** search the name, the version, the replica set name, the SRV host and, of any node, **a host written for it and its server's name and addresses**. `engine` keeps exactly that engine, `environment` every instance that **serves** that environment, alone or among
  others, `idDatacenter` the instances with a node in that datacenter, and `idDatacenterProvider` those with a node in any datacenter of that provider; all of them narrow the page and the total. Each page reads its nodes,
  their addresses and their servers with **one statement each** for all of its instances, so a list costs five statements however many instances it has.
- **Sort fields** ([Sorting](#sorting); default `NAME ASC`): `NAME`; `ENGINE`, alphabetical by the engine's name; `TOPOLOGY`, in the order the database enum declares; `DATACENTERS`, the
  list's own text (the datacenter names, each once, in the order of the first node in each, joined by `, `) in lower case; `ENVIRONMENTS`, the lists compared element by element in the
  order of the environment enum (a shorter list before a longer one that starts with it); `NODE_COUNT`; `CREATED_AT`; `UPDATED_AT`. `DATACENTERS` and `NODE_COUNT` are correlated
  subqueries of the list's one statement.
- `deleteDbInstance` deletes the instance, its nodes and its management accounts, with their secrets (`ON DELETE CASCADE`), unless an application database still uses it: `CONFLICT` (`app_database.id_db_instance` is `ON DELETE RESTRICT`).

**Management accounts.** `createDbAccount(input)`, `updateDbAccount(id, input)`, `deleteDbAccount(id)`, and `DbInstance.accounts` (the accounts of an instance, by username ignoring case, then by id; read only when
the query asks for the field). `dbAccount(id)` reads one (Phase 9, for the connection panel); there is no list of its own: the instance detail is where the SPA shows them. An account is `username` (1 to 128), `authDatabase`, `hostPattern`, `roles`, `notes`,
and a password that is **write-only**.

- **The password.** `DbAccountInput.password` and `DbAccountUpdateInput.password` are the only places a plaintext password enters the service, and no type answers one: an account carries `hasPassword: Boolean!` and
  `secretId: ID` (the secret's id, `null` when there is none), which is what `revealSecret` takes. On a **create**, absent or `null` stores none. On an **update**, absent leaves the stored password alone, **`null` removes it** and
  a string replaces it (or stores the first one). The text is kept exactly as typed (no trimming: a space may be part of a password), 1 byte to 64 KB of UTF-8 (`MAX_SECRET_PLAINTEXT_BYTES`), well-formed Unicode;
  an empty one is `BAD_USER_INPUT`, **not** a removal (`null` is). Validation runs before any statement.
- **How it is stored** (`src/modules/secret/store.mts`, the one place that calls `encryptSecret`; ADR-007), always in the transaction of the account: a **new** secret takes its id from `SELECT uuidv7()` (the ciphertext is
  bound to the id, so the id comes first), is encrypted for the purpose `db_account.password` under the ring's current key and inserted, and the account's `id_secret` points at it; a **changed** password is re-encrypted
  **in place** (same id and purpose, a fresh data key and IVs, the current `key_version`, `updated_at` set), so the pointer and the secret's identity do not move; both writes set `value_changed_at` to `now()`, the age of the password that the statistics count, and an update that names no password writes nothing to the secret; a **removed** password clears the pointer first and then
  deletes the `secret` row. A failure anywhere rolls the account and its secret back together. `deleteDbAccount` and `deleteDbInstance` delete the secrets too (the migration's `AFTER DELETE` trigger).
  An update **locks the account's row** (`SELECT ... FOR UPDATE OF db_account`) as it reads the pointer, and an application user's update locks its row the same way: two updates of one owner run one after the other,
  so neither leaves a secret with no owner or keeps a password the other removed.
- **The engine decides which fields an account has.** `authDatabase` (up to 64 characters) is MongoDB's `authSource` and must be `null` for every other engine; `hostPattern` (up to 255 characters of letters, digits and
  `. - _ : / %`) is MySQL's host part, defaults to `%` (a blank or `null` one is `%` too) and must be `null` for every other engine. Both are `BAD_USER_INPUT`, checked against the **stored** engine of the instance (the
  instance of a create is read first: `NOT_FOUND` when it does not exist or its id is no UUID; on an update the account and its engine are read in one statement inside the transaction). An account stays on its instance.
- **Roles** are up to 100 entries of 1 to 500 characters, trimmed, kept in order, free entries allowed: `knownRoles` and `unknownRoles` split them by the instance engine's catalogue (qpanel-common `checkRoles`), so the SPA can
  warn about an entry the catalogue does not know without refusing it. `roles` takes no `null` (an empty list clears them); on a create, absent is an empty list.
- **Qdrant has no users**: an account, or a user of a collection, is one API key, `username` its name and `password` the key, stored and revealed as any password. Neo4j and Qdrant have no `authDatabase` and no `hostPattern`.
- `username` takes no `null` or blank text; `authDatabase`, `hostPattern` and `notes` clear with `null` or a blank text. There is no uniqueness rule on `username` (the table has none: the same user may exist for two hosts).

## Page notes

`pageNote(page)` answers the note of one page of the panel, or `null`; `savePageNote(page, body)` writes it in place of the one
the page had and answers it. `page` is the page's path (starting with `/`, at most 512 characters) and is not tied to any row:
the note of a deleted record stays under a path nothing links to. `body` is trimmed, at most 10000 characters; a blank one
deletes the note and answers `null`. A note is free text, stored as it is: it is not a place for a secret.

## SSH access

How a server is reached over SSH (parent ADR-039 and ADR-043), in `src/modules/ssh/`. `Server.sshEndpoint` and `Server.sshUsers`
are read when asked for (one statement for the endpoint, one for the users, and one each for all their ways to log in, their
keys and their identities); so are `Server.sshAddresses` and `Server.sshHostKeys`, one each. The SDL is `src/modules/ssh/typeDefs.mts`.

| Operation | Does | Refusals |
|---|---|---|
| `setSshEndpoint(idServer, input)` | writes the endpoint whole, new or over the one there is | `NOT_FOUND` (the server), `BAD_USER_INPUT` |
| `deleteSshEndpoint(idServer)` | deletes it; the users stay | `NOT_FOUND`, `CONFLICT` (a server is reached through this one) |
| `knockServer(idServer, sequence)` | sends the stored knock sequence to the endpoint's host | `NOT_FOUND`, `BAD_USER_INPUT`, `RATE_LIMITED` |
| `sshJumpUsers(idServer)` | the users the server can be reached through | `NOT_FOUND` (no id) |
| `createSshUser(input)` | a user with their ways to log in, up to 16 keys and the secrets of both, in one transaction | `NOT_FOUND` (the server), `CONFLICT` (the name), `BAD_USER_INPUT` |
| `updateSshUser(id, input)` | changes what the input names; `logins` is the whole list of the ways | `NOT_FOUND`, `CONFLICT`, `BAD_USER_INPUT` |
| `deleteSshUser(id)` | the user, the keys, the secrets | `NOT_FOUND`, `CONFLICT` (a server is reached through them) |
| `createSshKey(idSshUser, input)` | one key of a user | `NOT_FOUND` (the user), `CONFLICT` (the label), `BAD_USER_INPUT` |
| `updateSshKey(id, input)` | changes what the input names; the kind does not change | `NOT_FOUND`, `CONFLICT`, `BAD_USER_INPUT` |
| `deleteSshKey(id)` | the key and its secrets | `NOT_FOUND` |
| `setSshAddresses(idServer, addresses)` | replaces the whole list of other addresses | `NOT_FOUND` (no endpoint), `CONFLICT` (a label), `BAD_USER_INPUT` |
| `addSshHostKey(idServer, publicKey)` | one host key of a server | `NOT_FOUND` (the server), `CONFLICT` (the key), `BAD_USER_INPUT` |
| `deleteSshHostKey(id)` | that host key | `NOT_FOUND` |
| `sshIdentities(search, limit, offset)`, `sshIdentity(id)` | the shared identities, by label | `NOT_FOUND`, `BAD_USER_INPUT` |
| `createSshIdentity(input)`, `updateSshIdentity(id, input)` | a shared identity, with the fields of a key | `NOT_FOUND`, `CONFLICT` (the label), `BAD_USER_INPUT` |
| `deleteSshIdentity(id)` | the identity and its secrets | `NOT_FOUND`, `CONFLICT` (a user has it) |
| `setSshUserIdentities(idSshUser, idIdentities)` | replaces the identities of a user | `NOT_FOUND` (the user), `BAD_USER_INPUT` (an identity) |

- **Endpoint.** `host` as a database node's (`readHost`), `port` 1 to 65535, default 22. `knockSequence` and `knockCloseSequence`
  are up to 16 ordered `{ port, protocol }` (`TCP` by default); `knockDelayMs` 0 to 60000 and `knockOpenSeconds` 1 to 86400. A
  closing sequence, a delay or an open time without a knock sequence is `BAD_USER_INPUT`.
- **Knock sent by qPanel.** `knockServer(idServer, sequence = OPEN)` sends the stored sequence (`OPEN` or `CLOSE`) from the machine this service runs on to the endpoint's `host`
  (`src/modules/ssh/knockResolver.mts`, `knockSender.mts`): a TCP port as a connection attempt dropped after 500 ms, a UDP port as one empty datagram, `knockDelayMs` between two
  (none when `null`). The caller names a server and a sequence, never a host or a port. `true` when every packet left, which does not prove that the port opened; `false` when the
  name has no address or there is no route to it. `BAD_USER_INPUT` for a server behind a jump user, an empty sequence, and one whose pauses and timeouts add up to more than 25 s
  (with at most 5 s for the lookup a call ends within 30 s, under nginx's 60 s). `NOT_FOUND` without an endpoint. At most 10 calls a minute per login (`RATE_LIMITS.sshKnock`,
  counted first). The audit row is written before the first packet, and without it nothing is sent. No address reaches an error, the log or Sentry. fwknop's encrypted packet is
  not sent.
- **Routes.** `idJumpUser` is an SSH user of another server that has an endpoint, and whose own route does not pass this server
  (`BAD_USER_INPUT`). A loop is something no constraint can see, so `setSshEndpoint` and `deleteSshEndpoint` run in a
  transaction that first takes a PostgreSQL advisory lock (`SSH_ROUTE_LOCK_KEY`, 4143000001). `SshEndpoint.jumps` walks the
  route and stops at a hop with no row or at a server it has passed.
- **Users.** `username` is what qpanel-common's `isSshUsername` takes, unique per server, case included.
- **Ways to log in.** `logins` is what `checkSshLogins` takes: 1 to 8 ordered ways, no two with the same steps. Each way
  (`SshLogin`, a row of `ssh_login`) has `methods`, and its own `password`, `otp` and `notes`. In an update `logins` is the whole
  list: an entry with the `id` of a way of the user rewrites it (a secret or `notes` left out stays), one without an `id` is a new
  way, and a way no entry names is deleted with its secrets. An id that is not a way of the user, or is named twice, is
  `BAD_USER_INPUT`. The update holds the user's row (`FOR UPDATE`), so two updates of one user take turns.
- **Keys.** `label` 1 to 100, unique per user. `publicKey` and `certificate` are one OpenSSH key line (a private key is not
  one, so it never lands in a column answered in clear); `location` one line, no quote, not starting with `-`. Only a
  `CERTIFICATE` key has a certificate, only a `SECURITY_KEY` a PIN. A private key is stored with LF line ends and a final one.
- **Secrets.** `password` and `otp` of a way, and `privateKey`, `passphrase` and `pin` of a key, are write-only, stored by `src/modules/secret/` under the
  purposes `ssh_user.password`, `ssh_user.otp`, `ssh_key.private_key`, `ssh_key.passphrase` and `ssh_key.pin` (an identity's three:
  `ssh_identity.…`), and answered as `has…` and a secret id. As for a database account's password: absent leaves it alone, `null` removes it, and
  `revealSecret` is the only plaintext.
- **Other addresses.** At most 8 `{ label, host, port }` per server, kept in the order given (`label` 1 to 100 and unique, `host` as
  the endpoint's, `port` default 22). They belong to the endpoint and go with it.
- **Host keys.** One `type base64` line of at most 2048 characters, whose type is the one inside the key; a comment is dropped. The key is read field by field: its name,
  then as many fields as its type has (at least one for a type not listed in `input.mts`), each whole, nothing left over, so a line a paste cut off is refused; a certificate type (`*-cert-v01@openssh.com`) is refused. They
  are answered oldest first with `keyType` and `fingerprint` (`SHA256:…`, as `ssh` prints it).
- **Shared identities.** A key that several users share, kept once, with the rules of a key; its label is unique among all
  identities. A user has at most 16. `SshEndpoint.jumps[].keyLocations` are the locations of a hop user's own keys, then those of
  their identities, each once.

## System users

The accounts of a server's operating system (parent ADR-110), a list apart from its SSH users, in `src/modules/systemUser/`.
`Server.systemUsers` is read when asked for, one statement, by username ignoring case.

| Operation | Does | Refusals |
|---|---|---|
| `createSystemUser(input)` | a user and its password, in one transaction | `NOT_FOUND` (the server), `CONFLICT` (the name), `BAD_USER_INPUT` |
| `updateSystemUser(id, input)` | changes what the input names | `NOT_FOUND`, `CONFLICT`, `BAD_USER_INPUT` |
| `deleteSystemUser(id)` | the user and its password | `NOT_FOUND` |

`username` is what qpanel-common's `isSshUsername` takes, unique per server, case included. `shell` (one line, at most 255
characters), `notes` and `password` are optional. The password is a secret of purpose `system_user.password`, answered as
`passwordSecretId` alone; in an update a field left out stays and `null` removes it.

## Application databases, their users and the connection data

Phase 9. The databases and users an application connects with (`app_database`, `app_database_user`, `subdomain_app_database`; migrations `001500` to `001700`), as opposed to the management accounts above, which administer an
instance. Everything is in `src/modules/appDatabase/`; the password of a user goes through the same `src/modules/secret/` functions as an account's (purpose `app_database_user.password`), and `revealSecret` serves both.

- **Databases.** `createAppDatabase(input: { idDbInstance, name })`, `updateAppDatabase(id, input: { name })` (a rename; a database never moves to another instance) and `deleteAppDatabase(id)`. The `name` is checked against the
  **engine of its instance**: PostgreSQL 1 to 63 bytes; MySQL 1 to 64 characters; MongoDB 1 to 63 bytes with none of `/ \ . " $ * < > : | ?` and no space; Neo4j 3 to 63 characters, an ASCII letter and then ASCII letters,
  digits, `.` and `-`, not starting with `system` in any case, stored in lower case; Qdrant (a **collection**) 1 to 255 characters with none of `< > : " / \ | ? *` and no control character; Redis a database index `0` to `15` written as text (no sign, no leading zero;
  the instance's `params` may allow more one day), and `0` alone on an instance with the `CLUSTER` topology, since a Redis Cluster has database 0 only. Trimmed, no NUL; anything else is `BAD_USER_INPUT`. A change of an
  instance's topology does not look at the databases it already has: one moved to `CLUSTER` keeps a database `3` until it is renamed (to `0`) or deleted. PostgreSQL and MySQL take other punctuation as typed: qpanel-common's connection builders escape it. A name is unique
  per instance: `CONFLICT`. An instance that still holds a database cannot be deleted (`CONFLICT`, `ON DELETE RESTRICT`); a database's delete takes its users, their secrets and their links with it.
- **Users.** `createAppDatabaseUser(input)`, `updateAppDatabaseUser(id, input)`, `deleteAppDatabaseUser(id)`, `appDatabaseUser(id)`. A user is `username` (1 to 128), `hostPattern` (**MySQL only**: `%` by default, `BAD_USER_INPUT` for any
  other engine, checked against the engine of the database's instance), `roles`, `notes` and the write-only `password` with the account rules (absent leaves it, `null` removes it, a string stores or replaces it, an empty string is
  `BAD_USER_INPUT`), and answers `hasPassword`, `secretId`, `knownRoles` and `unknownRoles` (`checkRoles` of the engine). There is no `authDatabase`. `(idAppDatabase, username)` is unique: `CONFLICT`, and the new secret rolls back with
  the insert. A user stays in its database. Its row answers the names of its database and instance (`databaseName`, `idDbInstance`, `instanceName`, `engine`), joined in the same statement.
- **Links.** `linkSubdomainDatabaseUser(idSubdomain, idAppDatabaseUser)` is idempotent (`INSERT ... ON CONFLICT DO NOTHING`; both ids must exist, else `NOT_FOUND`) and answers `true`;
  `unlinkSubdomainDatabaseUser(...)` answers `true` for a link it removed and `false` for none (a malformed id is `NOT_FOUND`). `Subdomain.databaseUsers` lists the linked users with their joined names, ordered by instance, database and
  username, in one statement however many there are; `AppDatabaseUser.subdomains` lists the subdomains (with `fqdn`) by domain and label. A link goes with its subdomain, its user or its database.
- **Instance detail.** `DbInstance.appDatabases { users subdomains }`: the databases of the instance by name, each with its users by username (ignoring case) and the subdomains that use any of them (each once, by domain and
  label), in **three statements** for the whole list. `AppDatabase.users` and `AppDatabase.subdomains` read their own only for a database that was not read with its instance (the one a mutation answers).
- **Connection data.** The SPA builds every connection string itself with qpanel-common's browser-safe `buildConnectionOutputs` (ADR-010); this service answers what its `ConnectionInput` reads, in fields that map one to one. From
  `appDatabaseUser(id)` and from `dbAccount(id)`: `instance { engine topology replicaSetName tls srvHost params nodes { host port position } }` (the nodes in `position` order; the GraphQL enums `DbEngine` and `DbTopology` are upper
  case and the SPA lower-cases them), `appDatabase { name }` or `authDatabase` for the database, and `username`, `hostPattern`, `roles` for the user. The password is not among them: the SPA calls `revealSecret(secretId)` and
  puts the plaintext into the builder itself.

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
| `BAD_REQUEST` | 400 | Bad request | bad JSON, a body with no operation, a syntax error, a validation error, a query over the depth, selection or token limit, failed CSRF prevention |
| `BAD_USER_INPUT` | 400 | Invalid input | a variable that does not coerce, or an argument a module refuses (a blank name, a text over its cap, a bad email, IBAN, country code or icon, a limit outside 1-100); a database check or length violation (`23514`, `22001`) |
| `INVALID_PASSWORD` | 400 | Invalid password | the "current password" of `changePassword` or `requestEmailChange`, or the password of `confirmPassword`, is not the admin's. Audited |
| `PASSWORD_REQUIRED` | 403 | Password required | `revealSecret` when the password was not typed within the last ten minutes: the SPA asks for it, sends `confirmPassword` and asks again. Nothing was revealed or audited |
| `WEAK_PASSWORD` | 400 | Password does not meet the policy | the new password of `changePassword` breaks the policy |
| `NOT_FOUND` | 404 | Not found | an unknown path, a missing row, or an id that is not a UUID |
| `MAIL_UNAVAILABLE` | 503 | Email is not available | `requestEmailChange` on a server with no mail set up, after the password check |
| `MAIL_FAILED` | 502 | The email could not be sent | SocketLabs refused one of the two mails of `requestEmailChange`; the pending change was cancelled |
| `METHOD_NOT_ALLOWED` | 405 | Method not allowed | anything but POST on the endpoint (GET included) |
| `CONFLICT` | 409 | Conflict | a unique name taken (`23505`), a row still referenced (`23503`, `23001`) |
| `PAYLOAD_TOO_LARGE` | 413 | Payload too large | a body over 256 KB |
| `RATE_LIMITED` | 429 | Too many requests | a qpanel-common `RateLimitError` (`revealSecret`, ...) |
| `GEOCODER_UNAVAILABLE` | 502 | The place search is not available | `geoRegionSearch`: OpenStreetMap did not answer, or answered no list of places |
| `INTERNAL_SERVER_ERROR` | 500 | Internal server error | anything else. **Masked**: the cause goes to `src/errors/report.mts`, which logs a name and a code, never a message or a stack (and see "Error reporting") |

**The codes are a contract with the SPA.** Never rename one. A new one goes in `src/errors/codes.mts` with its message and in this table.
`INVALID_PASSWORD`, `PASSWORD_REQUIRED`, `WEAK_PASSWORD`, `MAIL_UNAVAILABLE`, `MAIL_FAILED` and `GEOCODER_UNAVAILABLE` are answered inside a resolver, so they travel in the `errors` array of a **200**: the
status above is the one a client would get outside execution, and none is a session-ending status (the SPA ends a session on 401, 412, 499 and `FORBIDDEN`).

### Error reporting

With a `DSN`, every error the reporter logs (a masked `500`, a failed mail, an idle PostgreSQL client, a datastore that did not close,
an error nothing caught) and a failed boot are also sent to Sentry. A refusal (any code above but
`INTERNAL_SERVER_ERROR`) is never sent. The options and the scrubber are qpanel-common's (`observability/sentry`), and
`src/errors/sentry.mts` takes the text out of every error event first: **no exception message, message, extra, breadcrumb, request,
user or transaction leaves the service**, only the class of the error, the stack frames and the runtime. The service adds no tag,
extra or request data. koa-utils reports its Redis client's connection errors through the same SDK, so they lose their text too.
`NODE_ENV` is the Sentry environment. A process about to end waits at most 2 s for the events still held. Without a `DSN`, Sentry is
not started and nothing is sent.

An error nothing caught (a rejection or an exception) ends the process with exit 1, with a `DSN` or without: the reporter's one line,
a name and a code, never the message or the stack, then the flush. `watchUncaught` does it, and the SDK's own handlers print nothing.

## Audit trail

The app role appends to `audit_event` and cannot update or delete it. Every row carries the caller's `ip` and `user_agent` (`describeClient` of qpanel-common). **Never a
password, a hash or a token in `detail`.** A rate-limited request writes no row, and neither does the CRUD of the domain modules: the only actions of the domain operations are `secret_revealed` and `ssh_knock_sent`. The root `docs/data-model.md` lists every action.

| Action | Written by | `entity_type` / `entity_id` | `detail` |
|---|---|---|---|
| `password_changed` | `changePassword`, in the transaction that changes the hash | `admin` / `1` | `{ endedSessions }` |
| `password_change_refused` | `changePassword`, for a wrong current password, or one that stopped being current while the change ran | `admin` / `1` | `{ reason: 'wrong_password' }` or `{ reason: 'password_changed_meanwhile' }` |
| `email_change_requested` | `requestEmailChange`, once the password is right and mail is set up, before any mail | `admin` / `1` | `{ newEmail }` |
| `email_change_refused` | `requestEmailChange`, for a wrong current password | `admin` / `1` | `{ reason: 'wrong_password' }` |
| `secret_revealed` | `revealSecret`, after the decryption and before the plaintext is answered | `secret` / the secret's id | `{}` (never the value) |
| `ssh_knock_sent` | `knockServer`, before the first packet | `server` / the server's id | `{ sequence: 'open' }` or `{ sequence: 'close' }` |

**Reading it** (`src/modules/audit/`, reads only; `src/audit/writeAuditEvent.mts` stays the one writer here). Reading the log writes no row, and no operation changes it (the app role could not).

- `auditEvents(filter, sort, limit = 50, offset = 0): AuditEventPage!` answers `{ items, total }`, without a sort **newest first by `id`** (the identity column is insertion order and the primary key, so no index is needed and no two rows tie). `limit` is 1 to 100
  and `offset` at least 0, else `BAD_USER_INPUT`; an explicit `null` limit is 50. The count and the page are two statements.
- `sort` ([Sorting](#sorting)): `OCCURRED_AT`, `ACTION`, `ENTITY` (the entity's type, then its id), `IP` (the order of the addresses, IPv4 before IPv6, not of their text); the `id` breaks the ties.
- `AuditEventFilter { actions, entityType, entityId, from, to }`, every field optional and a blank text as absent as `null`. `actions` are names from `auditActions`, spelled exactly (`BAD_USER_INPUT` for any other; an empty list is every action;
  a repeated name counts once). `entityType` (up to 64 characters) and `entityId` (up to 128) match **exactly**, trimmed: no wildcard, no `ILIKE`. `from` and `to` are `YYYY-MM-DD` calendar dates in **UTC**, both days included:
  the rows from midnight UTC of `from` to before midnight UTC of the day after `to` (both sent as parameters of type `Date`, so a time zone cannot move them). `from` after `to` is `BAD_USER_INPUT`. Every condition is a parameter.
- `AuditEvent { id occurredAt action entityType entityId ip userAgent detail }`: `id` is the identity as text, `occurredAt` ISO 8601 UTC, `ip` the `inet` as text (`null` when the writer had none), `detail` the `jsonb` **as stored** (a
  `JSONObject`; its keys keep their case). No writer puts a secret in it (the table above), and this module adds nothing and filters nothing.
- `auditActions: [String!]!` answers the sorted list the filter takes (`src/modules/audit/actions.mts`, the actions of the root `docs/data-model.md`, written by this service and by public-authorization, authorization and `qpanel-db-setup`).
  The column is free text, so **a new action is added there in the same change as its writer**, or the log cannot be filtered by it.

Apollo runs with `csrfPrevention: true`, stack traces off, introspection on only when `NODE_ENV` is `development` or `test`, **one root field per operation** (an alias runs a field again, so a thousand aliases would be a thousand runs), a query depth limit of 10, at most 1000 selections in an operation (a fragment's
counted at every spread) and 5000 tokens in a document, batching off
and no landing page (a GET never reaches it). The endpoint is POST only, and the only body type read is JSON.

## Statistics

Three read-only queries (`src/modules/stats/`) answer every figure of the dashboard, the client page and the engine page. Nothing is cached and nothing is written, not even an audit row.

- **One statement per group of figures, aggregated in PostgreSQL** (`count(*) FILTER`, `GROUP BY`, `sum`), never rows pulled into Node and counted there. The statements are the functions of `src/modules/stats/statements.mts`, raw `sql` (so every
  table is written `qpanel.<table>`: `WithSchemaPlugin` does not reach raw SQL), and every value that is not a constant is a parameter. The statements of one query are sent at once; the figures of one query are not one snapshot.
- **Zeros are answered, not omitted**: `globalStats.instances` has an entry for each of the six engines, `appDatabases` one for each engine and each of the four environments **and shared** (`environment: null`, the instances that serve
  more than one environment), thirty in all, and `engineStats.appDatabases` its five. An instance that serves exactly one environment is counted under it, one that serves several under shared and nowhere else: nothing is counted twice. The rows come from the database's own enums (`unnest(enum_range(…))`, with `null` appended for shared) joined to the tables from the left, so an entry with nothing is a 0
  PostgreSQL counted; they are ordered as the enums are declared, shared last. `globalStats.staleCredentials.byPurpose` has its two entries the same way, from qpanel-common's `SECRET_PURPOSES` (a purpose is text, not a database enum).
- **Money is whole euro cents**, as `Float` in GraphQL (an `Int` is 32 bits and the yearly revenue of one client can pass it; a `Float` holds every integer up to 2^53). A price is widened to `bigint` before it is multiplied, and `sum` answers text,
  which the readers turn into a number. **Yearly** is each price times its invoices a year (MONTHLY 12, QUARTERLY 4, SEMIANNUAL 2, ANNUAL 1); **ONE_OFF** is invoiced once and is **not** part of it: it is `oneOffCents`. The figures
  come from every public domain and from every service of one that has a price (a service's client is its domain's); archived clients count.
- **`globalStats`**: `clients { active archived }`, `domains`, `subdomains`, `services`, `datacenters`; `instances` (instances and nodes per engine); `appDatabases` (databases and users per engine and environment); `expiry`; `revenue`; `staleCredentials`.
  - `expiry { expired within30Days within60Days within90Days }` counts from **the UTC date of the injected clock** (`utcDate(ctx.now())`), never the database's. `expired` is the domains whose date is before today; the three windows are
    **cumulative** and run from today to the day 30, 60 and 90 after it, both ends included, and a domain that has expired is in none of them.
  - `revenue { yearlyCents oneOffCents byRegistrar topClients }`: `byRegistrar` lists **every registrar**, the ones with no domain at 0, most yearly revenue first, then by name, then id, and counts domains only (a service has no registrar).
    `topClients` is the ten clients with the most yearly revenue, services included, a tie broken by id, and **leaves out a client whose yearly revenue is 0** (one that bills only a one-off, or nothing).
- **`clientStats(id)`**: `NOT_FOUND` for an id that is not a client's. `domains`, `subdomains`, `services`, `notes`; `appDatabases` (the databases and users the client reaches through the links of its subdomains, `count(distinct …)`, by the engine and
  environment of their instance); `yearlyCents`, `oneOffCents`; `nextExpiry { domainId domainName expiresOn daysToExpiry }`, the domain with the **earliest** date, **an expired one included** (its `daysToExpiry` is negative: the most urgent
  domain is the one that has already lapsed), a tie to the lowest id, `null` for a client with no domain.
- **`engineStats(engine)`**: figures of 0 for an engine nothing runs on, never `NOT_FOUND`. `instances`, `nodes`, `datacenters` (distinct datacenters holding a node), `accounts` (management accounts of its instances), `clients` (distinct clients that
  use one of its databases through a link), `versions` (each version in use with its instances, the most used first, then by version; `version: null` is "not known"), `appDatabases`.
  - `staleCredentials { total byPurpose { purpose count } }` (no field of an answer is named for a secret or a password: a schema test refuses it) counts **the passwords that have not changed for more than 12 months**: `secret.value_changed_at` before the instant a year before the injected clock (`utcYearBefore`: the same month, day and
    time in UTC; from a 29 February, the 28 February before). A value changed exactly a year ago is not counted. The column (qpanel-db-setup 0.2.0) is written by the secret store on a create and on a change of a password, and by nothing else: a
    master-key re-wrap updates every row, so `updated_at` could not say it. `total` is the sum of `byPurpose`. Nothing of a secret is read but its purpose and that date.

**Tests.** The unit tests (`test/unit/statsModule.test.mts`, `statsGrid.test.mts`) assert the text and the parameters of every statement and what each row becomes. `test/integration/stats.test.mts` runs the real SQL. The figures are
global and `qpanel_test` is shared, so the file holds a PostgreSQL advisory lock (`STATS_LOCK_KEY`) from its first row to its last and names every row `test-stats-…` (a killed run's leavings are deleted first). The service runs with **a clock
in the year 1000** (`startServer`'s `now` option), where no other file has a domain, so the expiry windows, `expired` and the old secrets (the scene's passwords changed around the year 999) are checked as the exact difference the file's rows make. What other files' rows move is checked twice inside one repeatable-read transaction: the service's statement,
and the independent count of `test/support/statsReference.mts`, which shares no code with the SQL.

## Health

`GET /health` answers `200 {"status":"ok","redis":true,"postgres":true}` or `503 {"status":"unavailable", ...}` with the flag of the store that
failed. A probe that takes over 2 seconds counts as failed. No error text is ever in the body. The Redis probe is a `PING` through the
cluster client as `qpanel_dev` (or the environment's user), the PostgreSQL probe is `SELECT 1` as `qpanel_<env>_app`, so a revoked grant or a
changed password shows here.

## Boot

`yarn start` checks, in this order, and stops at the first failure with one fixed line and exit code 1:

0. Infisical, when its settings are there (`### Infisical` under Environment);
1. the environment (`ConfigError`: variable names, never values);
2. **the master key ring**, read from `QPANEL_MASTER_KEY_PATH` with qpanel-common's `readMasterKeyRing` (a regular file, not a link, mode 0600).
   Failure: *The master key file cannot be read: check QPANEL_MASTER_KEY_PATH, that the file is a regular file (not a link), and that its mode is 0600.*
   The reader's own message and cause are dropped, because for a key file a parser excerpt is a key;
3. the datastores, opened;
4. the Redis namespace: `REDIS_KEY` must name a namespace the services seeded (qpanel-common's `assertRedisNamespace`). A wrong prefix would make
   every request answer 498 while the service looked healthy;
5. PostgreSQL answers `SELECT 1` as the app role;
6. Apollo starts and the port is bound.

The line after *listening on port* says which master key versions the process read, and which one wraps new secrets: `Master key versions loaded: 1, 2 (current 2)`.
Numbers only, in the log and not on `/health`, which asks for no token. The ring is read once: a version added to the file is loaded by a restart, and an operator
compares this line with `master-key status` of qpanel-db-setup before a rewrap or before an old version is removed.

A failure after step 3 closes the datastores first. SIGINT and SIGTERM stop the server, Apollo and the datastores, then exit 0.

## Domain reminders

`node src/cli/domainReminders.mts` mails the admin the domains close to their date, and is run once a day by a timer (systemd).
It serves no port and needs no Redis and no master key.

- **What is due.** Every public domain that expires from today (UTC) to 30 days ahead is reported when 30, 7 and 1 day are left. What was
  reported is a row of `domain_reminder` per domain, date and threshold, written **only after the mail was accepted**, so a failed
  run is repeated by the next one and a renewed domain starts over. A run that was skipped reports every threshold passed, once. A domain deleted while
  the mail goes out is left out of the record; the others are recorded in the same statement.
- **One mail** lists all that is due: the domain, its date, the days left, the registrar and whether it renews.
- **Environment.** `DATABASE_URL`, `SOCKETLABS_SERVER_ID`, `SOCKETLABS_SERVER_APIKEY`, `EMAIL_FROM` and `APP_DOMAIN` are required;
  `PLATFORM_NAME`, `DSN` and `NODE_ENV` optional. The env files and Infisical are read as by the service, for these names only.
- **Exit codes.** `0` nothing to send, or sent and recorded; `1` the mail was not accepted, nothing recorded; `2` the run could not
  be done (configuration, PostgreSQL, no admin account, anything unexpected), with one line that holds no value.

## Environment

| Variable | Needed | What |
|---|---|---|
| `REDIS_IS_CLUSTER` | yes | must be `1` |
| `REDIS_DB1_HOST` `REDIS_DB1_PORT` ... `REDIS_DB3_*` | yes | the three root nodes. Names fixed by `@axiumine/koa-utils` |
| `REDIS_USERNAME` `REDIS_PASSWORD` | yes | the ACL user of the environment (`qpanel_dev`, `qpanel_staging`, `qpanel_prod`) |
| `REDIS_KEY` | yes | `qpanel_<env>:`, trailing colon included. The prefix of every key |
| `DATABASE_URL` | yes | the **app role's** URL (`qpanel_<env>_app`), never a migrator or a superuser |
| `SESSION_VERIFY_KEY` | yes | the public key (base64 of 32 bytes) the sessions are checked with: this service only reads sessions, it cannot write one (ADR-053). Not a secret |
| `QPANEL_MASTER_KEY_PATH` | yes | the master key file (read once at boot) |
| `PORT` | no | default 4143; `0` asks for a free one |
| `HOST` | no | address to listen on, `127.0.0.1` by default: nginx, on the same host, reaches it |
| `NODE_ENV` | no | introspection is on only for `development` and `test`; any other value, or none, turns it off |
| `TRUST_PROXY` | no | `1` behind nginx: the client address is the **last** `X-Forwarded-For` entry, the one nginx appends |
| `SOCKETLABS_SERVER_ID` `SOCKETLABS_SERVER_APIKEY` `EMAIL_FROM` | no | mail for the email change; all three or none (`### Mail`). `APP_DOMAIN` (base URL of the SPA) and `PLATFORM_NAME` go with them |
| `DSN` | no | the Sentry DSN (`### Error reporting`); empty or absent, Sentry is not started |
| `DATABASE_URL_TEST` | tests | `qpanel_test_app` on `qpanel_test`; the test helper refuses any other role or database |

The service reads its environment from the process (direnv, systemd, CI). `src/index.mts` also loads `.env.shared` and `.env` by walking up from
the working directory, never overriding a value that is already set, so a plain `yarn start` works in a workspace shell. The names of what it set are
never printed with a value. Templates: `env.example` here, `env.shared.example` at the workspace root.

### Infisical

With the `INFISICAL_*` settings of the workspace's `env.shared.example`, `src/index.mts` then fills every variable of the
service that is still unset, `NODE_ENV` and `DATABASE_URL_TEST` excepted, from the folders `/shared` and
`/qpanel-admin-authenticated-resource` of the Infisical project (`INFISICAL_SECRET_PATHS` names others). What is already
set wins, nothing else those folders hold reaches the process, and a load that fails stops the boot with one line
(`src/infisical.mts`, parent ADR-040). ⚠️ The master key stays a file: Infisical may give its path, never the key.

The hooks and the tests never ask Infisical: they read the shell and the env files alone (the test settings,
`DATABASE_URL_TEST`, `REDIS_*`). CI has no `INFISICAL_*` setting and never asks.

## Development

Node 26.15.1 (`.nvmrc`), Yarn 4.18.1 through corepack. The sources are `.mts` and run as they are (Node strips the types): imports name their files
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
| `yarn test:mutation` | Stryker, mutation score 100, then the infrastructure check ("Mutation gate"). **Never by hand**: CI runs it on a `v*` tag |

The hooks run only light gates: `pre-commit` the secret guard and lint of the staged files; `pre-push` lint and types.
`.github/workflows/gates.yml` runs semgrep, trivy, lint and types on every pull request, on main and on a tag, `yarn test:cov` on a pull request
alone (parent ADR-096) and `yarn test:mutation` on a `v*` tag only. Run `yarn test:cov` yourself before a push. Never lower a threshold or remove a gate.
CI runs on `runner4`, the owner's dedicated CI server, a Dependabot pull request included.

A change that only adds or edits Markdown runs no gate and no CodeQL analysis in CI, and lint alone in `pre-push` (workspace
ADR-085, `.githooks/docs-only.sh`). A `*.md` under `src/`, `test/`, `migrations/`, `sql/` or `redis/`, a new root `README*` or
`LICENSE*`, and anything in doubt runs every gate.

### Tests

- **Unit** (`test/unit/`): the real Koa and Apollo stack on an ephemeral port, called with `fetch`, over a fake Redis (`test/support/fakeRedis.mts`, logs every
  command) and a Kysely over a recording driver (`fakeDb.mts`). Sessions are fixtures. The secret tests give the service a throwaway ring of random keys (`masterKeyRing` of `startTestApp`), make their secret rows
  with `encryptSecret`, and never call `decryptSecret` (the semgrep rule would refuse it): the reveal is the only way back, which is also the round trip they check. The master key tests use throwaway files in the OS temp directory
  (symlink, wrong mode, invalid contents, missing), never the real key.
- **Integration** (`test/integration/`): the real service, one file at a time (the app role's connections, "Mutation gate"). PostgreSQL as `qpanel_test_app` on `qpanel_test` (migrated already; a service never runs
  DDL). Redis as `qpanel_dev` under `qpanel_dev:test:<run id>:`: the helper refuses any other user, mints a unique run id per test file, and deletes
  exactly the keys it saw (the ACL has no `SCAN`). Sessions are written with qpanel-common's `createSession`, and the Keygrip record the namespace
  check needs is seeded under the prefix with a throwaway key. **Only `test/integration/account.test.mts` touches the `admin` row**, under the admin advisory lock
  (`test/support/db.mts`, the same key as qpanel-public-authorization's): the table is a singleton shared by every suite and every Stryker worker, so such a test
  takes the lock, empties the table, inserts the one row it needs and empties it again. `audit_event` cannot be cleaned: a test sends a `User-Agent` of its own and
  reads back only the rows that carry it.
  `@axiumine/koa-utils`' Redis client is a singleton built from `REDIS_*` at first import, so a file that boots the service boots it once.

## Mutation gate

Stryker counts a mutant as killed when a covering test fails, for whatever reason. A database that refused a connection or
cancelled a statement therefore "kills" a mutant that no test looked at, and the score reads 100 over a hole. What keeps the
score honest:

- **A bounded worker.** The service's pool opens 5 connections at most (`DATABASE_POOL_SIZE`). It is capped because the app role
  may hold only 40 connections in all, shared by every service that uses PostgreSQL (in production too), and `pg`'s default of 10
  would give this one a quarter of them. The integration files run one at a time, so one test process holds 8 at most: the test
  file's pool 2, an advisory lock 1, the service 5. Every file at once held 37.
- **Few workers.** The app role may hold 40 connections (`sql/bootstrap.sql` of `qpanel-db-setup`), shared by every suite on the
  database. Spare: 16 on a workstation, for the other repositories' suites, and 8 on CI, whose database belongs to the job. That
  is **3 workers on a workstation**. On CI the database is the job's own: `gates.yml` raises the role's limit and the server's
  `max_connections` to 8 connections a worker plus 8 spare for every core of the runner, and tells `stryker.config.mjs`
  (`MUTATION_ROLE_CONNECTION_LIMIT`): **one worker per core**. A machine short of cores gets fewer.
- **A lock wait is not a statement to cancel.** The role's `statement_timeout` is 15 s; the connection that waits for the admin or
  the statistics lock, and only that one, sets it to 0. The wait is bounded by the test support (100 s), its hook and Stryker's
  `timeoutMS` are longer.
- **`scripts/mutation-infra-check.mjs`** runs after Stryker, on `reports/mutation/mutation.json`. It fails the gate when a killed
  or runtime-error mutant died of the infrastructure: too many connections or no slot left, a statement or lock timeout, a server
  starting or stopping, a connection lost or refused (PostgreSQL's messages in English and in Italian, Redis's and Node's), or a
  lock that never came. It prints counts and mutant locations, never a reason. When it fails, the score is void: free the
  datastores (is another mutation run on `qpanel_test`?) and run the gate again. A mutant that makes such an error **by itself**,
  on every run, is a real kill: give it a narrow exception in `scripts/mutation-infra.mjs`, tied to its file and mutator, with
  the argument beside it. Today there is none.

What the check cannot see: Stryker keeps the reason of the first failed test only, a datastore failure inside the server reaches
a test as `INTERNAL_SERVER_ERROR`, and a mutant that timed out has no reason. The bounds above are what prevent those.

## Secrets and `revealSecret`

`revealSecret(id: ID!): String!` is a **mutation** (never cached; a query for it fails validation), and the one operation of the service that answers a plaintext. `id` is the `secretId` of an account, an application database user, an SSH user, key or shared identity, or a service credential. Everything that
encrypts or decrypts lives in `src/modules/secret/` (semgrep rule `qpanel-decrypt-only-in-secret-module`; `plaintext.mts` the password check, `store.mts` the writes, `resolvers.mts` the reveal). The order is the
security content, and nothing is answered until the last step has succeeded:

1. **The rate limit**, per admin, before any read: `assertUnderRateLimit(redis, keys, RATE_LIMITS.revealSecret, session.adminId)`, 30 a minute; over it, `RATE_LIMITED` (429), no read, no audit row. Every call counts, a mistyped id too.
2. **The row**: `NOT_FOUND` for an id that is no UUID (no statement at all) and for one that names no secret. The row's own id (the database's lower case) is what the ciphertext is bound to.
3. **The decryption**, with the ring's key of the version the row names: a secret written under an older version reveals as long as the ring holds that key. `decryptSecret` refuses a `purpose` outside `SECRET_PURPOSES`
   (`SecretInputError`) and fails with one error and one message for every other cause (`SecretDecryptionError`: a wrong key, a version the ring lacks, a flipped byte, a ciphertext moved to another row, which the AAD refuses).
   Either is a **generic 500**: the response is the fixed `INTERNAL_SERVER_ERROR` and the report is the error's name, never a message.
4. **The audit row**: `secret_revealed`, `entity_type = 'secret'`, `entity_id` the secret's id, an empty `detail`, the caller's address and `User-Agent`, written by the app role (append-only). ⚠️ **Fail closed**: if the insert
   fails, the plaintext is dropped with the error and the caller gets the generic 500. A reveal that cannot be recorded is not given.
5. **The plaintext** is returned: a local that went from `decryptSecret` to the `return`. Never logged, never in an error (`AppError` carries a code and nothing else), never in the audit row.

Not in a transaction: the audit row is the only write, so there is nothing to roll back with it. Key version: `encryptSecret` always uses the ring's current key; the rotation script (qpanel-db-setup) is what moves old rows.

`context.masterKeyRing` is read once at boot from `QPANEL_MASTER_KEY_PATH`; a service that cannot read the file never starts (above). The ring is used by `src/modules/secret/` and by nothing else.

## CI

`.github/workflows/gates.yml` runs on `runner4` only (documentation-only changes excepted, above): semgrep, trivy,
lint and types on every pull request, on main and on a tag; `yarn test:cov` (unit and integration) on a pull request alone (parent ADR-096); `yarn test:mutation` on a `v*` tag only. A failed mutation run keeps `reports/mutation/mutation.json` as the artifact `mutation-report` for 7 days. Qodana runs once per release in CI (parent ADR-057); there is no local Qodana gate.

- **Redis**: a throwaway three-master Redis 8.10.3 cluster in one Docker container (ports published on 127.0.0.1, derived from the run id, the next block if one does not bind), with the `qpanel_dev` ACL user
  created as qpanel-db-setup's `redis/bootstrap-acl.sh` does, and checked with `ACL DRYRUN` (prefix allowed, another key refused, `SCAN` refused).
- **PostgreSQL**: a 19.0 `docker run` container pinned by digest, started again if its host port does not bind (parent ADR-099). The real schema is built from the public package
  `@axiumine/qpanel-db-setup` (a devDependency, `^0.11.0`; no token is needed): its
  `sql/bootstrap.sql -v env=test` runs through `docker exec` as the container's superuser with throwaway passwords, then `yarn qpanel-db-setup migrate up --test`
  applies every migration as `qpanel_test_migrator`. The tests connect as `qpanel_test_app`. There is no hand copy of a table or a role here, and the tests that
  write the `admin` row and `audit_event` run in CI exactly as on the workstation. A new migration reaches this job after a release of the package and a range
  bump here (Dependabot ignores the package, as it ignores `qpanel-common`).

## Deviations and loose ends

- `session { expiresAt }` has no `rememberMe`: that value lives on the refresh hash, which this service does not read, and the access hash holds only `adminId` and
  the claims the login service chose.
- Who is calling, the audit row and the Sentry options come from qpanel-common 0.17.0. The password policy and the
  email normal form (`auth/credentials`) and the `passwordChange` rate limit (`RATE_LIMITS.passwordChange`) come from qpanel-common 0.3.0 since Phase 10.
- The mailer (`src/mail/`) is this service's own: it is the only one that sends mail today. If a second service sends, the two messages and `createMailer` are
  candidates for qpanel-common.
- Sentry gets no error text, here as from every service (parent ADR-028; `### Error reporting`). The log never had it either.
- Apollo's `stopOnTerminationSignals` is off: the process entry owns SIGINT and SIGTERM.
- Registrar and client (Phase 6): `registrar(id)` and `client(id)` answer `NOT_FOUND` for a missing row rather than `null`; the registrar `name` is unique **as typed** (the table's
  constraint is case-sensitive, so `OVH` and `ovh` can both exist); every `Registrar` carries its whole icon (`iconDataUrl`, up to 128 KB), lists included, which is fine for the
  handful of registrars an agency has; the pairs `total` and `items` are two statements, not one snapshot. `src/lists/` and `src/input/` are meant to be reused by the next
  domains (domains, datacenters, database instances), whose lists take the same arguments.
- Domains (Phase 7): the brief's `annualFeeCents` and `currency` are `priceCents` and nothing, as migration `001800` (ADR-019) has them; `invoiceFrequency` and `paymentTermsDays` are new. A `Domain` also answers
  `registrarName` and `clientName`, which the brief does not list: a domain list needs both and a page of at most 100 cannot resolve them from the registrar and client lists. A reference to a registrar or a client
  that does not exist is `BAD_USER_INPUT` (the foreign key would say `CONFLICT`, which the SPA reads as "still in use"). The same reading of an id that is not a UUID: an id **in an input or a filter** is
  `BAD_USER_INPUT`, the id an operation is **about** is `NOT_FOUND`.
- Subdomains and services (Phase 7): there is no `subdomain(id)` or `service(id)` query, the tree of `domain(id)` reads both; the billing columns of a service are flat fields written as a group (the brief names none),
  and the group is validated before the database, so the table's check never fires for a caller's mistake.
- Datacenters, database instances, accounts and `revealSecret` (Phase 8): the engine of an instance is immutable on an update (its accounts' fields depend on it); `nodes` are 1 to 50 and an update that names them replaces the list;
  `params` is flat and `null` is refused (`{}` clears); the `environment` filter keeps the instances that serve that environment (ADR-033 replaced the strict equality, which never matched a shared instance); `srvHost` is validated as a host name; the instance search also matches node hosts;
  `normalizeHost` accepts a single-label host (`db1`). A `JSONObject` scalar was added for `params`. The account has no list or `dbAccount(id)` of its own: `DbInstance.accounts` is the read. `username` is not unique, as the table.
  An empty password is `BAD_USER_INPUT` and `null` is the removal. The CRUD writes no audit row; `revealSecret` writes one and fails closed. Not here: the parent `docs/data-model.md` should list `secret_revealed`.
- Application databases (Phase 9): the Redis name is a plain index `0`-`15`, `0` alone on a cluster (the instance's `params` are not consulted); `DbInstanceNode` gained `position`, and `DbAccount` gained `instance`, so a connection string needs no second operation; the
  credential rules (`readCredentialCreate` / `readCredentialUpdate`, `applyEngineRules`) and the secret writes (`storeNewPassword`, `updateWithPassword`) are shared between accounts and application users. No audit row for the CRUD or the links.
- Audit log (Phase 11): `limit` defaults to 50 here (`readPaging` takes the default as a second argument), not the 25 of the other lists; the count scans the whole filtered table, which is fine for one admin's log and would want an index on `entity_type`,
  `occurred_at` or a cached count if it ever grows to millions.
- Statistics (Phase 10): `globalStats` runs eight statements, `clientStats` four and `engineStats` three, each aggregating in PostgreSQL; the zero entries (every engine, every environment and shared) come from the database's enums, so only the integration
  test can prove them. Money is a `Float` of whole cents. `startServer` takes a `now` option (the clock, `Date.now` by default) only so that the integration test can pin today. "Older
  than 12 months" is an instant, not a date: the secret changed before the same time of day a year earlier.

## Security

Report a vulnerability in private: see [`SECURITY.md`](./SECURITY.md).

## License

AGPL-3.0-or-later (parent ADR-047): the full text is in [`LICENSE`](./LICENSE).
