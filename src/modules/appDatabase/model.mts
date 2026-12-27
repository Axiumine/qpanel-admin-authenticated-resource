import { checkRoles } from '@axiumine/qpanel-common/catalogues/roles'
import type { AppDatabaseTable, AppDatabaseUserTable, DbEngine } from '@axiumine/qpanel-common/db/schema'
import type { Selectable } from 'kysely'

import type { SubdomainView } from '../subdomain/model.mts'

/**
 * An application database user as GraphQL answers it. ⚠️ **No password, no ciphertext, no hash**: `hasPassword` says whether one is stored
 * and `secretId` is what `revealSecret` takes. The names of its database and instance are joined in, so a list needs no second query.
 */
export interface AppDatabaseUserView {
  readonly id: string
  readonly idAppDatabase: string
  readonly databaseName: string
  readonly idDbInstance: string
  readonly instanceName: string
  readonly engine: DbEngine
  readonly username: string
  readonly authDatabase: string | null
  readonly hostPattern: string | null
  readonly roles: readonly string[]
  readonly hasPassword: boolean
  readonly secretId: string | null
  /** The entries of `roles` the engine's catalogue knows, in order. */
  readonly knownRoles: readonly string[]
  /** The free entries: the SPA warns about each, and the write was allowed. */
  readonly unknownRoles: readonly string[]
  readonly notes: string | null
  readonly createdAt: string
  readonly updatedAt: string
}

/**
 * An application database as GraphQL answers it. `users` and `subdomains` are there when the database was read as part of an instance
 * (one statement each for all its databases) and absent otherwise, when `AppDatabase.users` and `AppDatabase.subdomains` read their own.
 */
export interface AppDatabaseView {
  readonly id: string
  readonly idDbInstance: string
  readonly name: string
  readonly createdAt: string
  readonly updatedAt: string
  readonly users?: readonly AppDatabaseUserView[]
  readonly subdomains?: readonly SubdomainView[]
}

/** What a user's row is joined with: its database and that database's instance. */
export interface UserContext {
  readonly databaseName: string
  readonly idDbInstance: string
  readonly instanceName: string
  readonly engine: DbEngine
}

export type AppDatabaseUserRow = Selectable<AppDatabaseUserTable> & UserContext

export function toAppDatabase(row: Selectable<AppDatabaseTable>): AppDatabaseView {
  return {
    id: row.id,
    idDbInstance: row.idDbInstance,
    name: row.name,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}

export function toAppDatabaseUser(row: AppDatabaseUserRow): AppDatabaseUserView {
  const { known, unknown } = checkRoles(row.engine, row.roles)

  return {
    id: row.id,
    idAppDatabase: row.idAppDatabase,
    databaseName: row.databaseName,
    idDbInstance: row.idDbInstance,
    instanceName: row.instanceName,
    engine: row.engine,
    username: row.username,
    authDatabase: row.authDatabase,
    hostPattern: row.hostPattern,
    roles: row.roles,
    hasPassword: row.idSecret !== null,
    secretId: row.idSecret,
    knownRoles: known,
    unknownRoles: unknown,
    notes: row.notes,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}
