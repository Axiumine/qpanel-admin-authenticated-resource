import type { DbEngine, Environment } from '@thedoctorweb_agency/qpanel-common/db/schema'

/**
 * The rows of the two grids of the statistics, as PostgreSQL answers them and as GraphQL does. The statements answer every entry,
 * in order, the zeros included (`statements.mts`): these functions only turn the text of a count into a number.
 */

export interface EngineCountRow {
  readonly engine: DbEngine
  readonly instances: string
  readonly nodes: string
}

export interface EngineCountView {
  readonly engine: DbEngine
  readonly instances: number
  readonly nodes: number
}

export function engineCounts(rows: readonly EngineCountRow[]): EngineCountView[] {
  return rows.map(({ engine, instances, nodes }) => ({ engine, instances: Number(instances), nodes: Number(nodes) }))
}

export interface AppDatabaseCountRow {
  readonly engine: DbEngine
  /** `null` for the instances that serve every environment: the "shared" entry. */
  readonly environment: Environment | null
  readonly databases: string
  readonly users: string
}

export interface AppDatabaseCountView {
  readonly engine: DbEngine
  readonly environment: Environment | null
  readonly databases: number
  readonly users: number
}

export function appDatabaseCounts(rows: readonly AppDatabaseCountRow[]): AppDatabaseCountView[] {
  return rows.map(({ engine, environment, databases, users }) => ({
    engine,
    environment,
    databases: Number(databases),
    users: Number(users)
  }))
}
