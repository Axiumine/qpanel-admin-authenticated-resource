import { checkRoles } from '@thedoctorweb_agency/qpanel-common/catalogues/roles'
import type { DbAccountTable, DbEngine } from '@thedoctorweb_agency/qpanel-common/db/schema'
import type { Selectable } from 'kysely'

/**
 * The management account as GraphQL answers it. ⚠️ **No password, no ciphertext, no hash**: `hasPassword` says whether one is stored
 * and `secretId` is what `revealSecret` takes. The plaintext is answered by that one mutation and by nothing else.
 */
export interface DbAccountView {
  readonly id: string
  readonly idDbInstance: string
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

/** `engine` is the engine of the account's instance, which the catalogue to check the roles against depends on. */
export function toDbAccount(row: Selectable<DbAccountTable>, engine: DbEngine): DbAccountView {
  const { known, unknown } = checkRoles(engine, row.roles)

  return {
    id: row.id,
    idDbInstance: row.idDbInstance,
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
