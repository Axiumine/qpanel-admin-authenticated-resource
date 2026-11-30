import type { DbInstanceNodeTable, DbInstanceTable } from '@thedoctorweb_agency/qpanel-common/db/schema'
import type { Selectable } from 'kysely'

/** A server of an instance as GraphQL answers it. `datacenterName` is a join, so a list needs no second query. */
export interface DbInstanceNodeView {
  readonly id: string
  readonly idDatacenter: string
  readonly datacenterName: string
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

/** A node row with the name of its datacenter. */
export type DbNodeRow = Selectable<DbInstanceNodeTable> & { readonly datacenterName: string }

export function toDbInstanceNode(row: DbNodeRow): DbInstanceNodeView {
  return {
    id: row.id,
    idDatacenter: row.idDatacenter,
    datacenterName: row.datacenterName,
    host: row.host,
    port: row.port,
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
    nodes: nodes.map(toDbInstanceNode),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}
