import type { Database, DbEngine, DomainKind, Environment, InvoiceFrequency } from '@axiumine/qpanel-common/db/schema'
import { DB_ENGINES, ENVIRONMENTS } from '@axiumine/qpanel-common/db/schema'
import { SECRET_PURPOSES } from '@axiumine/qpanel-common/encryption/secretCipher'
import type { Kysely } from 'kysely'

/**
 * A second, independent way to compute the statistics, written for the integration test: read the rows of the tables in one
 * repeatable-read transaction and count them in JavaScript, then compare with what the service's own SQL answers inside the same
 * transaction. The service never does this (it aggregates in PostgreSQL); the test does, because it shares no code with the SQL it
 * checks, and because a transaction's snapshot is the only way to compare exact figures of tables other test files write to.
 */

/** Invoices a year of each frequency: the multiplier of a price. One-off is invoiced once and is not yearly revenue. */
const PER_YEAR: Record<InvoiceFrequency, number> = { monthly: 12, quarterly: 4, semiannual: 2, annual: 1, one_off: 0 }

export interface Snapshot {
  readonly clients: { id: string; legalName: string; archivedAt: Date | null }[]
  readonly registrars: { id: string; name: string }[]
  readonly domains: {
    id: string
    kind: DomainKind
    idClient: string | null
    idRegistrar: string | null
    priceCents: number | null
    invoiceFrequency: InvoiceFrequency | null
    expiresOn: string | null
  }[]
  readonly subdomains: { id: string; idDomain: string }[]
  readonly services: { idSubdomain: string; priceCents: number | null; invoiceFrequency: InvoiceFrequency | null }[]
  readonly datacenters: { id: string }[]
  readonly instances: { id: string; engine: DbEngine; environments: Environment[]; version: string | null }[]
  readonly nodes: { idDbInstance: string; idDatacenter: string }[]
  readonly accounts: { idDbInstance: string }[]
  readonly appDatabases: { id: string; idDbInstance: string }[]
  readonly users: { id: string; idAppDatabase: string }[]
  readonly links: { idSubdomain: string; idAppDatabaseUser: string }[]
  readonly secrets: { purpose: string; valueChangedAt: Date }[]
}

/** Every table the statistics read, whole. Call it on the transaction that also runs the statement under test. */
export async function readSnapshot(trx: Kysely<Database>): Promise<Snapshot> {
  return {
    clients: await trx.selectFrom('client').select(['id', 'legalName', 'archivedAt']).execute(),
    registrars: await trx.selectFrom('registrar').select(['id', 'name']).execute(),
    domains: await trx
      .selectFrom('domain')
      .select(['id', 'kind', 'idClient', 'idRegistrar', 'priceCents', 'invoiceFrequency', 'expiresOn'])
      .execute(),
    subdomains: await trx.selectFrom('subdomain').select(['id', 'idDomain']).execute(),
    services: await trx.selectFrom('service').select(['idSubdomain', 'priceCents', 'invoiceFrequency']).execute(),
    datacenters: await trx.selectFrom('datacenter').select('id').execute(),
    instances: await trx.selectFrom('dbInstance').select(['id', 'engine', 'environments', 'version']).execute(),
    nodes: await trx.selectFrom('dbInstanceNode').select(['idDbInstance', 'idDatacenter']).execute(),
    accounts: await trx.selectFrom('dbAccount').select('idDbInstance').execute(),
    appDatabases: await trx.selectFrom('appDatabase').select(['id', 'idDbInstance']).execute(),
    users: await trx.selectFrom('appDatabaseUser').select(['id', 'idAppDatabase']).execute(),
    links: await trx.selectFrom('subdomainAppDatabase').select(['idSubdomain', 'idAppDatabaseUser']).execute(),
    secrets: await trx.selectFrom('secret').select(['purpose', 'valueChangedAt']).execute()
  }
}

export interface Money {
  yearlyCents: number
  oneOffCents: number
}

interface Priced {
  readonly idClient: string
  readonly idRegistrar: string | null
  readonly priceCents: number
  readonly invoiceFrequency: InvoiceFrequency
}

/** A public domain has everything a LAN website lacks. */
type PublicDomain = Snapshot['domains'][number] & {
  idClient: string
  idRegistrar: string
  priceCents: number
  invoiceFrequency: InvoiceFrequency
  expiresOn: string
}

const publicDomains = (snapshot: Snapshot): PublicDomain[] =>
  snapshot.domains.filter((domain): domain is PublicDomain => domain.kind === 'public')

/** Every priced public domain, and every service of one with a price, as the client it bills. */
function priced(snapshot: Snapshot): Priced[] {
  const domains = publicDomains(snapshot)
  const domainOf = new Map(domains.map((domain) => [domain.id, domain]))
  const lan = new Set(snapshot.domains.filter((domain) => domain.kind === 'lan').map((domain) => domain.id))
  const subdomainOf = new Map(snapshot.subdomains.map((subdomain) => [subdomain.id, subdomain]))
  const rows: Priced[] = domains.map((domain) => ({ ...domain }))

  for (const service of snapshot.services) {
    if (service.priceCents === null || service.invoiceFrequency === null) continue

    const idDomain = subdomainOf.get(service.idSubdomain)?.idDomain ?? ''

    if (lan.has(idDomain)) continue

    const domain = domainOf.get(idDomain)

    if (domain === undefined) throw new Error('A service whose domain is not in the snapshot.')

    rows.push({
      idClient: domain.idClient,
      idRegistrar: null,
      priceCents: service.priceCents,
      invoiceFrequency: service.invoiceFrequency
    })
  }

  return rows
}

function money(rows: readonly Priced[]): Money {
  return {
    yearlyCents: rows.reduce((sum, row) => sum + row.priceCents * PER_YEAR[row.invoiceFrequency], 0),
    oneOffCents: rows.filter((row) => row.invoiceFrequency === 'one_off').reduce((sum, row) => sum + row.priceCents, 0)
  }
}

export function totalRevenue(snapshot: Snapshot): Money {
  return money(priced(snapshot))
}

/** One entry per registrar (the ones with no domain too), unordered. */
export function registrarRevenue(snapshot: Snapshot) {
  return snapshot.registrars.map((registrar) => {
    const rows = publicDomains(snapshot)
      .filter((domain) => domain.idRegistrar === registrar.id)
      .map((domain) => ({ ...domain }))

    return { id: registrar.id, name: registrar.name, domains: rows.length, ...money(rows) }
  })
}

/** The ten clients with the most yearly revenue, ties by id, those with 0 left out. */
export function topClients(snapshot: Snapshot) {
  const rows = priced(snapshot)

  return snapshot.clients
    .map((client) => ({
      id: client.id,
      legalName: client.legalName,
      ...money(rows.filter((row) => row.idClient === client.id))
    }))
    .filter((client) => client.yearlyCents > 0)
    .sort((a, b) => b.yearlyCents - a.yearlyCents || (a.id < b.id ? -1 : 1))
    .slice(0, 10)
}

export function counts(snapshot: Snapshot) {
  return {
    activeClients: snapshot.clients.filter((client) => client.archivedAt === null).length,
    archivedClients: snapshot.clients.filter((client) => client.archivedAt !== null).length,
    domains: publicDomains(snapshot).length,
    subdomains: snapshot.subdomains.length,
    services: snapshot.services.length,
    datacenters: snapshot.datacenters.length
  }
}

export function expiry(snapshot: Snapshot, today: string, in30: string, in60: string, in90: string) {
  const within = (end: string) =>
    publicDomains(snapshot).filter((domain) => domain.expiresOn >= today && domain.expiresOn <= end).length

  return {
    expired: publicDomains(snapshot).filter((domain) => domain.expiresOn < today).length,
    within30Days: within(in30),
    within60Days: within(in60),
    within90Days: within(in90)
  }
}

/** The instances and nodes of each engine, in the order of the enum, 0 for an engine with none. */
export function instancesPerEngine(snapshot: Snapshot) {
  return DB_ENGINES.map((engine) => {
    const ids = new Set(snapshot.instances.filter((instance) => instance.engine === engine).map((instance) => instance.id))

    return { engine, instances: ids.size, nodes: snapshot.nodes.filter((node) => ids.has(node.idDbInstance)).length }
  })
}

/** The application databases and users of each engine and environment (shared last): every engine's five entries, engines first. */
export function appDatabaseGrid(snapshot: Snapshot, engines: readonly DbEngine[] = DB_ENGINES) {
  const instanceOf = new Map(snapshot.instances.map((instance) => [instance.id, instance]))
  const databaseOf = new Map(snapshot.appDatabases.map((database) => [database.id, database]))

  return engines.flatMap((engine) =>
    [...ENVIRONMENTS, null].map((environment) => {
      const instance = (idDbInstance: string) => instanceOf.get(idDbInstance)
      // An instance that serves one environment is in that entry; one that serves several is in the shared one (null).
      const bucketOf = (served: readonly Environment[]) => (served.length === 1 ? served[0] : null)
      const inBucket = (idDbInstance: string) => {
        const found = instance(idDbInstance)

        return found?.engine === engine && bucketOf(found.environments) === environment
      }

      return {
        engine,
        environment,
        databases: snapshot.appDatabases.filter((database) => inBucket(database.idDbInstance)).length,
        users: snapshot.users.filter((user) => inBucket(databaseOf.get(user.idAppDatabase)?.idDbInstance ?? '')).length
      }
    })
  )
}

/** The figures of one engine: what `engineStats` answers besides its versions and its databases. */
export function engineFigures(snapshot: Snapshot, engine: DbEngine) {
  const ids = new Set(snapshot.instances.filter((instance) => instance.engine === engine).map((instance) => instance.id))
  const nodes = snapshot.nodes.filter((node) => ids.has(node.idDbInstance))
  const databases = new Set(
    snapshot.appDatabases.filter((database) => ids.has(database.idDbInstance)).map((database) => database.id)
  )
  const users = new Set(snapshot.users.filter((user) => databases.has(user.idAppDatabase)).map((user) => user.id))
  const subdomains = new Set(snapshot.links.filter((link) => users.has(link.idAppDatabaseUser)).map((link) => link.idSubdomain))
  const domainIds = new Set(
    snapshot.subdomains.filter((subdomain) => subdomains.has(subdomain.id)).map((subdomain) => subdomain.idDomain)
  )

  return {
    instances: ids.size,
    nodes: nodes.length,
    datacenters: new Set(nodes.map((node) => node.idDatacenter)).size,
    accounts: snapshot.accounts.filter((account) => ids.has(account.idDbInstance)).length,
    clients: new Set(
      snapshot.domains.flatMap((domain) => (domainIds.has(domain.id) && domain.idClient !== null ? [domain.idClient] : []))
    ).size
  }
}

/** The versions of an engine and their instances, as a map (the order is the statement's business: most used first, then by name). */
export function engineVersions(snapshot: Snapshot, engine: DbEngine): Map<string | null, number> {
  const versions = new Map<string | null, number>()

  for (const instance of snapshot.instances.filter((found) => found.engine === engine)) {
    versions.set(instance.version, (versions.get(instance.version) ?? 0) + 1)
  }

  return versions
}

/** The secrets whose value last changed before `cutoff`, of each purpose in the order of the list, 0 for a purpose with none. */
export function staleSecrets(snapshot: Snapshot, cutoff: Date) {
  return SECRET_PURPOSES.map((purpose) => ({
    purpose,
    count: snapshot.secrets.filter((secret) => secret.purpose === purpose && secret.valueChangedAt < cutoff).length
  }))
}
