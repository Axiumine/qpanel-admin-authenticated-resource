import type { DbEngine } from '@axiumine/qpanel-common/db/schema'
import { SECRET_PURPOSES } from '@axiumine/qpanel-common/encryption/secretCipher'
import { type RawBuilder, sql } from 'kysely'

import type { AppDatabaseCountRow, EngineCountRow, StaleSecretRow } from './grid.mts'
import { BILLING, type MoneyRow, ONE_OFF_CENTS, YEARLY_CENTS } from './sql.mts'

/**
 * Every raw statement of the statistics, one function each, so that an integration test can run the very statement a resolver sends
 * inside a repeatable-read transaction next to an independent read of the same tables (`test/integration/stats.test.mts`). A function
 * only builds the statement: `readOne` and `readAll` run it. The row types are what PostgreSQL answers, as text for a count or a sum.
 */

/** How many clients `topClients` lists. */
export const TOP_CLIENTS = 10

/**
 * The rows of the grids come from the enums of the database, so that a figure with no row is 0 and not missing: every engine of
 * `qpanel.db_engine`, and every environment of `qpanel.environment` followed by null, the "shared" entry of the instances that serve
 * more than one environment. A grid is ordered as the enums are declared, null last.
 */
const EVERY_ENGINE = sql`unnest(enum_range(null::qpanel.db_engine)) as e(engine)`
const EVERY_ENVIRONMENT = sql`unnest(array_append(enum_range(null::qpanel.environment), null)) as v(environment)`

/**
 * The one grid entry the instance `i` is counted in: its environment when it serves exactly one, null ("shared") when it serves
 * several. One entry for each instance, so nothing is counted twice.
 */
const GRID_ENVIRONMENT = sql`case when cardinality(i.environments) = 1 then i.environments[1]::qpanel.environment end`

export interface GlobalCountsRow {
  readonly activeClients: string
  readonly archivedClients: string
  readonly domains: string
  readonly subdomains: string
  readonly services: string
  readonly datacenters: string
}

export interface ExpiryRow {
  readonly expired: string
  readonly within30Days: string
  readonly within60Days: string
  readonly within90Days: string
}

export interface RegistrarRevenueRow extends MoneyRow {
  readonly id: string
  readonly name: string
  readonly domains: string
}

export interface ClientRevenueRow extends MoneyRow {
  readonly id: string
  readonly legalName: string
}

export interface ClientCountsRow {
  readonly domains: string
  readonly subdomains: string
  readonly services: string
  readonly notes: string
}

export interface EngineFiguresRow {
  readonly instances: string
  readonly nodes: string
  readonly datacenters: string
  readonly accounts: string
  readonly clients: string
}

export interface VersionRow {
  readonly version: string | null
  readonly instances: string
}

/** What the agency keeps, counted: the archived clients apart from the others, the domains without the LAN websites. */
export function globalCounts() {
  return sql<GlobalCountsRow>`select
  (select count(*) from qpanel.client where archived_at is null) as active_clients,
  (select count(*) from qpanel.client where archived_at is not null) as archived_clients,
  (select count(*) from qpanel.domain where kind = 'public') as domains,
  (select count(*) from qpanel.subdomain) as subdomains,
  (select count(*) from qpanel.service) as services,
  (select count(*) from qpanel.datacenter) as datacenters`
}

/** The instances and the nodes of each engine, 0 for an engine with none. */
export function engineInstances() {
  return sql<EngineCountRow>`select e.engine, count(distinct i.id) as instances, count(n.id) as nodes
from ${EVERY_ENGINE}
left join qpanel.db_instance i on i.engine = e.engine
left join qpanel.db_instance_node n on n.id_db_instance = i.id
group by e.engine
order by e.engine`
}

/** The application databases and their users for each engine of the rows `engines` (`e(engine)`) and each environment entry. */
function appDatabasesOf(engines: RawBuilder<unknown>) {
  return sql<AppDatabaseCountRow>`select e.engine, v.environment, count(distinct d.id) as databases, count(u.id) as users
from ${engines}
cross join ${EVERY_ENVIRONMENT}
left join (qpanel.db_instance i
  join qpanel.app_database d on d.id_db_instance = i.id
) on i.engine = e.engine and ${GRID_ENVIRONMENT} is not distinct from v.environment
left join qpanel.app_database_user u on u.id_app_database = d.id
group by e.engine, v.environment
order by e.engine, v.environment`
}

/** The application databases and users of every engine and environment. */
export function appDatabaseGrid() {
  return appDatabasesOf(EVERY_ENGINE)
}

/** The domains that have expired before `today` and those that expire from `today` to the end of each window (dates, `YYYY-MM-DD`). */
export function expiryCounts(today: string, in30: string, in60: string, in90: string) {
  return sql<ExpiryRow>`select
  count(*) filter (where expires_on < ${today}::date) as expired,
  count(*) filter (where expires_on between ${today}::date and ${in30}::date) as within_30_days,
  count(*) filter (where expires_on between ${today}::date and ${in60}::date) as within_60_days,
  count(*) filter (where expires_on between ${today}::date and ${in90}::date) as within_90_days
from qpanel.domain`
}

/**
 * For each purpose of `SECRET_PURPOSES`, in that order, the secrets whose value last changed before `cutoff` (an ISO 8601 instant),
 * 0 for a purpose with none. ⚠️ `value_changed_at`, never `updated_at`: a re-wrap of the master key updates every row and changes no
 * value. The purpose of a secret is text, not a database enum, so the list is the library's.
 */
export function staleSecrets(cutoff: string) {
  return sql<StaleSecretRow>`select p.purpose, count(s.id) as secrets
from unnest(${SECRET_PURPOSES}::text[]) with ordinality as p(purpose, position)
left join qpanel.secret s on s.purpose = p.purpose and s.value_changed_at < ${cutoff}::timestamptz
group by p.purpose, p.position
order by p.position`
}

/** What every priced domain and service bills in all. */
export function revenueTotal() {
  return sql<MoneyRow>`with ${BILLING}
select ${YEARLY_CENTS} as yearly_cents, ${ONE_OFF_CENTS} as one_off_cents
from billing b`
}

/** What the domains of each registrar bill, the registrars with none included. */
export function registrarRevenue() {
  return sql<RegistrarRevenueRow>`select r.id, r.name, count(b.id) as domains, ${YEARLY_CENTS} as yearly_cents, ${ONE_OFF_CENTS} as one_off_cents
from qpanel.registrar r
left join qpanel.domain b on b.id_registrar = r.id
group by r.id, r.name
order by yearly_cents desc, r.name asc, r.id asc`
}

/** The clients with the most yearly revenue, ten at most, the ones whose yearly revenue is 0 left out. */
export function topClientRevenue() {
  return sql<ClientRevenueRow>`with ${BILLING}
select t.id, t.legal_name, t.yearly_cents, t.one_off_cents
from (
  select c.id, c.legal_name, ${YEARLY_CENTS} as yearly_cents, ${ONE_OFF_CENTS} as one_off_cents
  from billing b
  join qpanel.client c on c.id = b.id_client
  group by c.id, c.legal_name
) t
where t.yearly_cents > 0
order by t.yearly_cents desc, t.id asc
limit ${TOP_CLIENTS}`
}

/**
 * One row for the client `id`, none when there is no such client: the public domains, subdomains, services and notes it has.
 * The subdomains and services of its LAN websites are counted with the others.
 */
export function clientCounts(id: string) {
  return sql<ClientCountsRow>`select
  (select count(*) from qpanel.domain where id_client = c.id and kind = 'public') as domains,
  (select count(*)
    from qpanel.subdomain sd
    join qpanel.domain d on d.id = sd.id_domain
    where d.id_client = c.id) as subdomains,
  (select count(*)
    from qpanel.service s
    join qpanel.subdomain sd on sd.id = s.id_subdomain
    join qpanel.domain d on d.id = sd.id_domain
    where d.id_client = c.id) as services,
  (select count(*) from qpanel.client_note where id_client = c.id) as notes
from qpanel.client c
where c.id = ${id}`
}

/** What the client `id` bills: a row of zeros for a client with nothing. */
export function clientRevenue(id: string) {
  return sql<MoneyRow>`with ${BILLING}
select ${YEARLY_CENTS} as yearly_cents, ${ONE_OFF_CENTS} as one_off_cents
from billing b
where b.id_client = ${id}`
}

/**
 * The application databases and users the client `id` reaches through the links of its subdomains, for every engine and
 * environment. A user linked to two subdomains, or a database with two linked users, is counted once.
 */
export function clientAppDatabases(id: string) {
  return sql<AppDatabaseCountRow>`with reached as (
  select i.engine, ${GRID_ENVIRONMENT} as environment, d.id as id_app_database, u.id as id_app_database_user
  from qpanel.domain dm
  join qpanel.subdomain sd on sd.id_domain = dm.id
  join qpanel.subdomain_app_database l on l.id_subdomain = sd.id
  join qpanel.app_database_user u on u.id = l.id_app_database_user
  join qpanel.app_database d on d.id = u.id_app_database
  join qpanel.db_instance i on i.id = d.id_db_instance
  where dm.id_client = ${id}
)
select e.engine, v.environment, count(distinct r.id_app_database) as databases, count(distinct r.id_app_database_user) as users
from ${EVERY_ENGINE}
cross join ${EVERY_ENVIRONMENT}
left join reached r on r.engine = e.engine and r.environment is not distinct from v.environment
group by e.engine, v.environment
order by e.engine, v.environment`
}

/** The instances, nodes, datacenters, management accounts and clients of `engine`. */
export function engineFigures(engine: DbEngine) {
  return sql<EngineFiguresRow>`select
  (select count(*) from qpanel.db_instance where engine = ${engine}) as instances,
  (select count(*)
    from qpanel.db_instance_node n
    join qpanel.db_instance i on i.id = n.id_db_instance
    where i.engine = ${engine}) as nodes,
  (select count(distinct n.id_datacenter)
    from qpanel.db_instance_node n
    join qpanel.db_instance i on i.id = n.id_db_instance
    where i.engine = ${engine}) as datacenters,
  (select count(*)
    from qpanel.db_account a
    join qpanel.db_instance i on i.id = a.id_db_instance
    where i.engine = ${engine}) as accounts,
  (select count(distinct dm.id_client)
    from qpanel.db_instance i
    join qpanel.app_database d on d.id_db_instance = i.id
    join qpanel.app_database_user u on u.id_app_database = d.id
    join qpanel.subdomain_app_database l on l.id_app_database_user = u.id
    join qpanel.subdomain sd on sd.id = l.id_subdomain
    join qpanel.domain dm on dm.id = sd.id_domain
    where i.engine = ${engine}) as clients`
}

/** The versions of `engine` in use and how many instances run each, the most used first (`null`: the version is not known). */
export function engineVersions(engine: DbEngine) {
  return sql<VersionRow>`select version, count(*) as instances
from qpanel.db_instance
where engine = ${engine}
group by version
order by instances desc, version asc`
}

/** The application databases and users of `engine`, for every environment. */
export function engineAppDatabases(engine: DbEngine) {
  return appDatabasesOf(sql`(select ${engine}::qpanel.db_engine as engine) as e`)
}
