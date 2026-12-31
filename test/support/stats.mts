/**
 * The statements of the statistics as PostgreSQL receives them, whitespace collapsed (the source lays them out over several lines),
 * and the helpers the unit and integration tests of the module share.
 */
export const flat = (sql: string): string => sql.replace(/\s+/gu, ' ').trim()

export const BILLING_SQL =
  "billing as ( select d.id_client, d.price_cents, d.invoice_frequency from qpanel.domain d where d.kind = 'public' union all select d.id_client, s.price_cents, s.invoice_frequency from qpanel.service s join qpanel.subdomain sd on sd.id = s.id_subdomain join qpanel.domain d on d.id = sd.id_domain where s.price_cents is not null and d.kind = 'public' )"

export const YEARLY_SQL =
  "coalesce(sum(b.price_cents::bigint * case b.invoice_frequency when 'monthly' then 12 when 'quarterly' then 4 when 'semiannual' then 2 when 'annual' then 1 else 0 end), 0)"

export const ONE_OFF_SQL = "coalesce(sum(b.price_cents::bigint) filter (where b.invoice_frequency = 'one_off'), 0)"

/** The rows of the grids: every engine of the database's enum, and every environment of its enum followed by null ("shared"). */
const EVERY_ENGINE_SQL = 'unnest(enum_range(null::qpanel.db_engine)) as e(engine)'
const EVERY_ENVIRONMENT_SQL = 'unnest(array_append(enum_range(null::qpanel.environment), null)) as v(environment)'
/** The one entry an instance is counted in: its environment when it serves exactly one, null when it serves several. */
const GRID_ENVIRONMENT_SQL = 'case when cardinality(i.environments) = 1 then i.environments[1]::qpanel.environment end'

const appDatabasesSql = (engines: string): string =>
  `select e.engine, v.environment, count(distinct d.id) as databases, count(u.id) as users from ${engines} cross join ${EVERY_ENVIRONMENT_SQL} left join (qpanel.db_instance i join qpanel.app_database d on d.id_db_instance = i.id ) on i.engine = e.engine and ${GRID_ENVIRONMENT_SQL} is not distinct from v.environment left join qpanel.app_database_user u on u.id_app_database = d.id group by e.engine, v.environment order by e.engine, v.environment`

/** Every statement `globalStats` sends, and the parameters it sends with it, for a clock of 2026-11-27 at noon (UTC). */
export const GLOBAL_STATEMENTS: Record<string, readonly unknown[]> = {
  "select (select count(*) from qpanel.client where archived_at is null) as active_clients, (select count(*) from qpanel.client where archived_at is not null) as archived_clients, (select count(*) from qpanel.domain where kind = 'public') as domains, (select count(*) from qpanel.subdomain) as subdomains, (select count(*) from qpanel.service) as services, (select count(*) from qpanel.datacenter) as datacenters":
    [],
  [`select e.engine, count(distinct i.id) as instances, count(n.id) as nodes from ${EVERY_ENGINE_SQL} left join qpanel.db_instance i on i.engine = e.engine left join qpanel.db_instance_node n on n.id_db_instance = i.id group by e.engine order by e.engine`]:
    [],
  [appDatabasesSql(EVERY_ENGINE_SQL)]: [],
  'select count(*) filter (where expires_on < $1::date) as expired, count(*) filter (where expires_on between $2::date and $3::date) as within_30_days, count(*) filter (where expires_on between $4::date and $5::date) as within_60_days, count(*) filter (where expires_on between $6::date and $7::date) as within_90_days from qpanel.domain':
    ['2026-11-27', '2026-11-27', '2026-12-27', '2026-11-27', '2027-01-26', '2026-11-27', '2027-02-25'],
  [`with ${BILLING_SQL} select ${YEARLY_SQL} as yearly_cents, ${ONE_OFF_SQL} as one_off_cents from billing b`]: [],
  [`select r.id, r.name, count(b.id) as domains, ${YEARLY_SQL} as yearly_cents, ${ONE_OFF_SQL} as one_off_cents from qpanel.registrar r left join qpanel.domain b on b.id_registrar = r.id group by r.id, r.name order by yearly_cents desc, r.name asc, r.id asc`]:
    [],
  [`with ${BILLING_SQL} select t.id, t.legal_name, t.yearly_cents, t.one_off_cents from ( select c.id, c.legal_name, ${YEARLY_SQL} as yearly_cents, ${ONE_OFF_SQL} as one_off_cents from billing b join qpanel.client c on c.id = b.id_client group by c.id, c.legal_name ) t where t.yearly_cents > 0 order by t.yearly_cents desc, t.id asc limit $1`]:
    [10],
  'select p.purpose, count(s.id) as secrets from unnest($1::text[]) with ordinality as p(purpose, position) left join qpanel.secret s on s.purpose = p.purpose and s.value_changed_at < $2::timestamptz group by p.purpose, p.position order by p.position':
    [
      [
        'db_account.password',
        'app_database_user.password',
        'ssh_user.password',
        'ssh_user.otp',
        'ssh_key.private_key',
        'ssh_key.passphrase',
        'ssh_key.pin',
        'service_credential.secret',
        'ssh_identity.private_key',
        'ssh_identity.passphrase',
        'ssh_identity.pin',
        'datacenter_provider.password',
        'system_user.password'
      ],
      '2025-11-27T12:00:00.000Z'
    ]
}

/** The ids the client and engine tests use. */
export const CLIENT_ID = '0192e8a0-0000-7000-8000-0000000000c1'

/** The statements of `clientStats(CLIENT_ID)`, with their parameters (the lookup of the next expiry is the query builder's). */
export const CLIENT_STATEMENTS: Record<string, readonly unknown[]> = {
  "select (select count(*) from qpanel.domain where id_client = c.id and kind = 'public') as domains, (select count(*) from qpanel.subdomain sd join qpanel.domain d on d.id = sd.id_domain where d.id_client = c.id) as subdomains, (select count(*) from qpanel.service s join qpanel.subdomain sd on sd.id = s.id_subdomain join qpanel.domain d on d.id = sd.id_domain where d.id_client = c.id) as services, (select count(*) from qpanel.client_note where id_client = c.id) as notes from qpanel.client c where c.id = $1":
    [CLIENT_ID],
  [`with ${BILLING_SQL} select ${YEARLY_SQL} as yearly_cents, ${ONE_OFF_SQL} as one_off_cents from billing b where b.id_client = $1`]:
    [CLIENT_ID],
  [`with reached as ( select i.engine, ${GRID_ENVIRONMENT_SQL} as environment, d.id as id_app_database, u.id as id_app_database_user from qpanel.domain dm join qpanel.subdomain sd on sd.id_domain = dm.id join qpanel.subdomain_app_database l on l.id_subdomain = sd.id join qpanel.app_database_user u on u.id = l.id_app_database_user join qpanel.app_database d on d.id = u.id_app_database join qpanel.db_instance i on i.id = d.id_db_instance where dm.id_client = $1 ) select e.engine, v.environment, count(distinct r.id_app_database) as databases, count(distinct r.id_app_database_user) as users from ${EVERY_ENGINE_SQL} cross join ${EVERY_ENVIRONMENT_SQL} left join reached r on r.engine = e.engine and r.environment is not distinct from v.environment group by e.engine, v.environment order by e.engine, v.environment`]:
    [CLIENT_ID],
  'select "id", "name", "expires_on" from "qpanel"."domain" where "id_client" = $1 and "kind" = $2 order by "expires_on", "id" limit $3':
    [CLIENT_ID, 'public', 1]
}

/** The statements of `engineStats(POSTGRES)`. */
export const ENGINE_STATEMENTS: Record<string, readonly unknown[]> = {
  'select (select count(*) from qpanel.db_instance where engine = $1) as instances, (select count(*) from qpanel.db_instance_node n join qpanel.db_instance i on i.id = n.id_db_instance where i.engine = $2) as nodes, (select count(distinct n.id_datacenter) from qpanel.db_instance_node n join qpanel.db_instance i on i.id = n.id_db_instance where i.engine = $3) as datacenters, (select count(*) from qpanel.db_account a join qpanel.db_instance i on i.id = a.id_db_instance where i.engine = $4) as accounts, (select count(distinct dm.id_client) from qpanel.db_instance i join qpanel.app_database d on d.id_db_instance = i.id join qpanel.app_database_user u on u.id_app_database = d.id join qpanel.subdomain_app_database l on l.id_app_database_user = u.id join qpanel.subdomain sd on sd.id = l.id_subdomain join qpanel.domain dm on dm.id = sd.id_domain where i.engine = $5) as clients':
    ['postgres', 'postgres', 'postgres', 'postgres', 'postgres'],
  'select version, count(*) as instances from qpanel.db_instance where engine = $1 group by version order by instances desc, version asc':
    ['postgres'],
  [appDatabasesSql('(select $1::qpanel.db_engine as engine) as e')]: ['postgres']
}

const ENGINES = ['MONGODB', 'REDIS', 'POSTGRES', 'MYSQL', 'NEO4J', 'QDRANT']
const ENVIRONMENTS = ['DEVELOPMENT', 'TESTING', 'STAGING', 'PRODUCTION', null]

/**
 * The grid of application databases GraphQL answers: one entry per engine and per environment (and shared), engines first. `figures`
 * names the entries that are not 0 as `ENGINE/ENVIRONMENT` (`POSTGRES/SHARED` for no environment): `[databases, users]`.
 */
export function expectedGrid(figures: Record<string, [number, number]>, engines = ENGINES) {
  return engines.flatMap((engine) =>
    ENVIRONMENTS.map((environment) => {
      const [databases, users] = figures[`${engine}/${environment ?? 'SHARED'}`] ?? [0, 0]

      return { engine, environment, databases, users }
    })
  )
}

/**
 * The rows of the application database grid as PostgreSQL answers them: every entry, in the order of the enums, counts as text.
 * `figures` is the one of `expectedGrid`; `engines` are the names GraphQL gives them.
 */
export function gridRows(figures: Record<string, [number, number]> = {}, engines = ENGINES) {
  return expectedGrid(figures, engines).map(({ engine, environment, databases, users }) => ({
    engine: engine.toLowerCase(),
    environment: environment === null ? null : environment.toLowerCase(),
    databases: String(databases),
    users: String(users)
  }))
}

/** The rows of the instances of each engine as PostgreSQL answers them: `figures` maps an engine to `[instances, nodes]`. */
export function engineRows(figures: Record<string, [number, number]> = {}) {
  return ENGINES.map((engine) => {
    const [instances, nodes] = figures[engine] ?? [0, 0]

    return { engine: engine.toLowerCase(), instances: String(instances), nodes: String(nodes) }
  })
}

/** The rows of the old secrets as PostgreSQL answers them: one for each purpose, in the order of the list, counts as text. */
export function secretRows(dbAccounts = 0, appDatabaseUsers = 0) {
  return [
    { purpose: 'db_account.password', secrets: String(dbAccounts) },
    { purpose: 'app_database_user.password', secrets: String(appDatabaseUsers) },
    ...[
      'ssh_user.password',
      'ssh_user.otp',
      'ssh_key.private_key',
      'ssh_key.passphrase',
      'ssh_key.pin',
      'service_credential.secret',
      'ssh_identity.private_key',
      'ssh_identity.passphrase',
      'ssh_identity.pin',
      'datacenter_provider.password',
      'system_user.password'
    ].map((purpose) => ({
      purpose,
      secrets: '0'
    }))
  ]
}

/** The counts GraphQL answers for the old secrets: one for each purpose, 0 for the ones a test gives no number. */
export function expectedByPurpose(dbAccounts = 0, appDatabaseUsers = 0) {
  return [
    { purpose: 'DB_ACCOUNT_PASSWORD', count: dbAccounts },
    { purpose: 'APP_DATABASE_USER_PASSWORD', count: appDatabaseUsers },
    ...[
      'SSH_USER_PASSWORD',
      'SSH_USER_OTP',
      'SSH_KEY_PRIVATE_KEY',
      'SSH_KEY_PASSPHRASE',
      'SSH_KEY_PIN',
      'SERVICE_CREDENTIAL_SECRET',
      'SSH_IDENTITY_PRIVATE_KEY',
      'SSH_IDENTITY_PASSPHRASE',
      'SSH_IDENTITY_PIN',
      'DATACENTER_PROVIDER_PASSWORD',
      'SYSTEM_USER_PASSWORD'
    ].map((purpose) => ({
      purpose,
      count: 0
    }))
  ]
}
