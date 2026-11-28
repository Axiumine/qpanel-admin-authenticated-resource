import type { Database, DbEngine } from '@thedoctorweb_agency/qpanel-common/db/schema'
import type { Kysely } from 'kysely'

import { appDatabaseCounts, type AppDatabaseCountView } from './grid.mts'
import { readAll, readOne } from './sql.mts'
import { engineAppDatabases, engineFigures, engineVersions } from './statements.mts'

export interface EngineStatsView {
  readonly engine: DbEngine
  readonly instances: number
  readonly nodes: number
  readonly datacenters: number
  readonly accounts: number
  readonly clients: number
  readonly versions: { readonly version: string | null; readonly instances: number }[]
  readonly appDatabases: AppDatabaseCountView[]
}

/**
 * The figures of one engine. `engine` is a value of the GraphQL enum, so it is one of the four and names a figure of 0 when nothing
 * runs on it: the page of an engine nobody uses answers zeros, not `NOT_FOUND`.
 *
 * - `datacenters` is how many distinct datacenters hold at least one node of the engine.
 * - `accounts` are the management accounts of its instances.
 * - `clients` is how many distinct clients use one of its application databases through a subdomain link.
 * - `versions` lists each version in use with its instances, the most used first, and `null` for the instances with no version known.
 */
export async function readEngineStats(db: Kysely<Database>, engine: DbEngine): Promise<EngineStatsView> {
  const [counts, versions, appDatabases] = await Promise.all([
    readOne(db, engineFigures(engine)),
    readAll(db, engineVersions(engine)),
    readAll(db, engineAppDatabases(engine))
  ])

  return {
    engine,
    instances: Number(counts.instances),
    nodes: Number(counts.nodes),
    datacenters: Number(counts.datacenters),
    accounts: Number(counts.accounts),
    clients: Number(counts.clients),
    versions: versions.map((row) => ({ version: row.version, instances: Number(row.instances) })),
    appDatabases: appDatabaseCounts(appDatabases)
  }
}
