import { defaultNodePort, defaultServerAddress } from '@axiumine/qpanel-common/connection/defaults'
import type {
  DbEngine,
  DbInstanceNodeAddressTable,
  DbInstanceNodeTable,
  DbInstanceTable
} from '@axiumine/qpanel-common/db/schema'
import type { Selectable } from 'kysely'

import type { ServerView } from '../server/model.mts'

/** One thing a node listens on: what a connection uses, and what was written for it (`null` for a default). */
export interface DbNodeAddressView {
  readonly host: string
  readonly port: number
  readonly customHost: string | null
  readonly customPort: number | null
}

/** A server of an instance as GraphQL answers it. `datacenterName` and `serverName` are joined, so a list needs no second query. */
export interface DbInstanceNodeView {
  readonly id: string
  readonly idDatacenter: string
  readonly datacenterName: string
  /** `null` only for a node written before a node named its server. */
  readonly idServer: string | null
  readonly serverName: string | null
  /** At least one, in the order they were written. */
  readonly addresses: readonly DbNodeAddressView[]
  /** Those of the first address: what a connection uses. */
  readonly host: string
  readonly port: number
  readonly nodeRole: string | null
  /** The index in the instance's list: the order the builders of qpanel-common read, the first node being the one a single-host output names. */
  readonly position: number
}

/** The instance as GraphQL answers it. Its accounts are `DbInstance.accounts`, a field resolver of the account module. */
export interface DbInstanceView {
  readonly id: string
  readonly engine: Selectable<DbInstanceTable>['engine']
  readonly name: string
  readonly version: string | null
  readonly topology: Selectable<DbInstanceTable>['topology']
  readonly replicaSetName: string | null
  /** At least one, in the order of the database's enum. */
  readonly environments: Selectable<DbInstanceTable>['environments']
  readonly tls: boolean
  readonly srvHost: string | null
  readonly params: Record<string, unknown>
  readonly notes: string | null
  /** In the order the admin wrote them (`position`). */
  readonly nodes: readonly DbInstanceNodeView[]
  readonly createdAt: string
  readonly updatedAt: string
}

/** A node row with the name of its datacenter, its server and its addresses in order. */
export type DbNodeRow = Selectable<DbInstanceNodeTable> & {
  readonly datacenterName: string
  readonly server: ServerView | undefined
  readonly addresses: readonly Pick<Selectable<DbInstanceNodeAddressTable>, 'host' | 'port'>[]
}

/**
 * A node with its defaults filled in: the server's address (its name when it has none left) for a host that was not written, the
 * engine's port for a port that was not. A node with no address listens on the defaults alone.
 */
export function toDbInstanceNode(engine: DbEngine, row: DbNodeRow): DbInstanceNodeView {
  const { server } = row
  const defaultHost = server === undefined ? '' : (defaultServerAddress(server) ?? server.name)
  const defaultPort = defaultNodePort(engine, row.nodeRole)
  const resolve = ({ host, port }: Pick<Selectable<DbInstanceNodeAddressTable>, 'host' | 'port'>): DbNodeAddressView => ({
    host: host ?? defaultHost,
    port: port ?? defaultPort,
    customHost: host,
    customPort: port
  })
  const [head = { host: null, port: null }, ...others] = row.addresses
  const first = resolve(head)

  return {
    id: row.id,
    idDatacenter: row.idDatacenter,
    datacenterName: row.datacenterName,
    idServer: row.idServer,
    serverName: server?.name ?? null,
    addresses: [first, ...others.map(resolve)],
    host: first.host,
    port: first.port,
    nodeRole: row.nodeRole,
    position: row.position
  }
}

/** `nodes` are the rows of this instance only, already in order. */
export function toDbInstance(row: Selectable<DbInstanceTable>, nodes: readonly DbNodeRow[]): DbInstanceView {
  return {
    id: row.id,
    engine: row.engine,
    name: row.name,
    version: row.version,
    topology: row.topology,
    replicaSetName: row.replicaSetName,
    environments: row.environments,
    tls: row.tls,
    srvHost: row.srvHost,
    params: row.params,
    notes: row.notes,
    nodes: nodes.map((node) => toDbInstanceNode(row.engine, node)),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}
