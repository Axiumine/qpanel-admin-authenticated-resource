import type { ServerSystemUserTable } from '@axiumine/qpanel-common/db/schema'
import type { Selectable } from 'kysely'

/** A system user as GraphQL answers it. ⚠️ **No password and no ciphertext.** */
export interface SystemUserView {
  readonly id: string
  readonly idServer: string
  readonly username: string
  readonly shell: string | null
  readonly notes: string | null
  readonly hasPassword: boolean
  readonly passwordSecretId: string | null
  readonly createdAt: string
  readonly updatedAt: string
}

export function toSystemUser(row: Selectable<ServerSystemUserTable>): SystemUserView {
  return {
    id: row.id,
    idServer: row.idServer,
    username: row.username,
    shell: row.shell,
    notes: row.notes,
    hasPassword: row.idPasswordSecret !== null,
    passwordSecretId: row.idPasswordSecret,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}
