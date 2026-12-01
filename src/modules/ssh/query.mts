import type { Database } from '@thedoctorweb_agency/qpanel-common/db/schema'
import type { Kysely } from 'kysely'

import { type SshKeyView, type SshLoginView, toSshKey, toSshLogin } from './model.mts'

/** The ways to log in of these users, each user's in order: one statement for any number of users. Never called with none. */
export async function loginsOfUsers(db: Kysely<Database>, idUsers: readonly string[]): Promise<SshLoginView[]> {
  const rows = await db.selectFrom('sshLogin').selectAll().where('idSshUser', 'in', idUsers).orderBy('position').execute()

  return rows.map(toSshLogin)
}

/** The keys of these users, by label (ignoring case), then id: one statement for any number of users. Never called with none. */
export async function keysOfUsers(db: Kysely<Database>, idUsers: readonly string[]): Promise<SshKeyView[]> {
  const rows = await db
    .selectFrom('sshKey')
    .selectAll()
    .where('idSshUser', 'in', idUsers)
    .orderBy((eb) => eb.fn('lower', ['label']))
    .orderBy('id')
    .execute()

  return rows.map(toSshKey)
}
