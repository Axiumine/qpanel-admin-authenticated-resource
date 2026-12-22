import type { Database } from '@axiumine/qpanel-common/db/schema'
import type { Kysely } from 'kysely'

import { type SshIdentityView, type SshKeyView, type SshLoginView, toSshIdentity, toSshKey, toSshLogin } from './model.mts'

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

/** Shared identities with how many users have each, still to be narrowed, ordered and selected. */
export function identities(db: Kysely<Database>) {
  return db
    .selectFrom('sshIdentity')
    .selectAll('sshIdentity')
    .select((eb) =>
      eb
        .selectFrom('sshUserIdentity')
        .whereRef('sshUserIdentity.idSshIdentity', '=', 'sshIdentity.id')
        .select((count) => count.fn.countAll<string>().as('users'))
        .as('userCount')
    )
    .$narrowType<{ userCount: string }>()
}

/**
 * The shared identities of these users, each with the user that has it, by label (ignoring case), then id: one statement for any
 * number of users. Never called with none.
 */
export async function identitiesOfUsers(
  db: Kysely<Database>,
  idUsers: readonly string[]
): Promise<{ readonly idSshUser: string; readonly identity: SshIdentityView }[]> {
  const rows = await identities(db)
    .innerJoin('sshUserIdentity as link', 'link.idSshIdentity', 'sshIdentity.id')
    .select('link.idSshUser')
    .where('link.idSshUser', 'in', idUsers)
    .orderBy((eb) => eb.fn('lower', ['sshIdentity.label']))
    .orderBy('sshIdentity.id')
    .execute()

  return rows.map(({ idSshUser, ...row }) => ({ idSshUser, identity: toSshIdentity(row) }))
}
