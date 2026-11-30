import type { DbEngine, Environment } from '@thedoctorweb_agency/qpanel-common/db/schema'
import type { SecretPurpose } from '@thedoctorweb_agency/qpanel-common/encryption/secretCipher'

/**
 * The rows of the grids of the statistics (a figure per engine, per engine and environment, per secret purpose), as PostgreSQL
 * answers them and as GraphQL does. The statements answer every entry, in order, the zeros included (`statements.mts`): these
 * functions only turn the text of a count into a number, and add up the total of the old secrets.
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
  /** `null` for the instances that serve more than one environment: the "shared" entry. */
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

export interface StaleSecretRow {
  readonly purpose: SecretPurpose
  readonly secrets: string
}

/** ⚠️ No field here is named for a secret or a password: the schema's guard keeps such names off every answer. */
export interface StaleCredentialsView {
  readonly total: number
  readonly byPurpose: { readonly purpose: SecretPurpose; readonly count: number }[]
}

export function staleCredentialCounts(rows: readonly StaleSecretRow[]): StaleCredentialsView {
  const byPurpose = rows.map(({ purpose, secrets }) => ({ purpose, count: Number(secrets) }))

  return { total: byPurpose.reduce((total, entry) => total + entry.count, 0), byPurpose }
}
