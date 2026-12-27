import type { Database } from '@axiumine/qpanel-common/db/schema'
import type { MasterKeyRing } from '@axiumine/qpanel-common/encryption/masterKeyRing'
import { type Kysely, sql } from 'kysely'

import type { RequestContext } from '../../context.mts'
import { orNotFound, readId } from '../../input/id.mts'
import { storeNewPassword, updateWithSecrets } from '../secret/store.mts'
import {
  readSshUserCreate,
  readSshUserUpdate,
  type SshUserCreate,
  type SshUserCreateInput,
  type SshUserFieldsInput
} from './input.mts'
import { insertSshKey } from './keyResolvers.mts'
import { insertSshLogin, writeSshLogins } from './logins.mts'
import { type SshIdentityView, type SshKeyView, type SshLoginView, type SshUserView, toSshUser } from './model.mts'
import { identitiesOfUsers, keysOfUsers, loginsOfUsers } from './query.mts'

/**
 * `Server.sshUsers`: the server's users, by username (ignoring case), then id, each with its ways to log in, its keys and its
 * shared identities. Four statements for any number of users, one for a server with none (`in ()` is not SQL).
 */
export async function listSshUsers(server: { id: string }, _args: unknown, { db }: RequestContext): Promise<SshUserView[]> {
  const rows = await db
    .selectFrom('sshUser')
    .selectAll()
    .where('idServer', '=', server.id)
    .orderBy((eb) => eb.fn('lower', ['username']))
    .orderBy('id')
    .execute()

  if (rows.length === 0) return []

  const ids = rows.map((row) => row.id)
  const logins = await loginsOfUsers(db, ids)
  const keys = await keysOfUsers(db, ids)
  const shared = await identitiesOfUsers(db, ids)

  return rows.map((row) =>
    toSshUser(
      row,
      logins.filter((login) => login.idSshUser === row.id),
      keys.filter((key) => key.idSshUser === row.id),
      shared.filter((link) => link.idSshUser === row.id).map((link) => link.identity)
    )
  )
}

/** `SshUser.logins`. A user read through its server carries them; one that comes out of a mutation asks for its own. */
export async function listSshLogins(
  user: { id: string; logins?: readonly SshLoginView[] },
  _args: unknown,
  { db }: RequestContext
): Promise<readonly SshLoginView[]> {
  return user.logins ?? loginsOfUsers(db, [user.id])
}

/** `SshUser.keys`, as `SshUser.logins`. */
export async function listSshKeys(
  user: { id: string; keys?: readonly SshKeyView[] },
  _args: unknown,
  { db }: RequestContext
): Promise<readonly SshKeyView[]> {
  return user.keys ?? keysOfUsers(db, [user.id])
}

/** `SshUser.identities`, as `SshUser.logins`. */
export async function listUserIdentities(
  user: { id: string; identities?: readonly SshIdentityView[] },
  _args: unknown,
  { db }: RequestContext
): Promise<readonly SshIdentityView[]> {
  return user.identities ?? (await identitiesOfUsers(db, [user.id])).map((link) => link.identity)
}

/** The user's row and account password, their ways to log in, their keys and the secrets of both, in the caller's transaction. */
async function insertSshUser(
  trx: Kysely<Database>,
  ring: MasterKeyRing,
  idServer: string,
  { values, password, logins, keys }: SshUserCreate
): Promise<SshUserView> {
  const idPasswordSecret = await storeNewPassword(trx, ring, 'ssh_user.password', password ?? undefined)
  const row = await trx
    .insertInto('sshUser')
    .values({ ...values, idServer, idPasswordSecret })
    .returningAll()
    .executeTakeFirstOrThrow()

  // One statement at a time: a transaction has one connection.
  for (const [position, way] of logins.entries()) await insertSshLogin(trx, ring, row.id, position, way)
  for (const key of keys) await insertSshKey(trx, ring, row.id, key)

  return toSshUser(row)
}

/**
 * `Mutation.createSshUser`. The server must exist (`NOT_FOUND`: it is the parent). The user, their ways, keys and secrets are
 * one transaction. A username taken on the server, or two keys with one label, is a unique violation: `CONFLICT`.
 */
export async function createSshUser(
  _parent: unknown,
  args: { input: SshUserCreateInput },
  { db, masterKeyRing }: RequestContext
): Promise<SshUserView> {
  const idServer = readId(args.input.idServer)
  const write = readSshUserCreate(args.input)

  orNotFound(await db.selectFrom('server').select('id').where('id', '=', idServer).executeTakeFirst())

  return await db.transaction().execute(async (trx) => await insertSshUser(trx, masterKeyRing, idServer, write))
}

/** `Mutation.updateSshUser`: sets what the input names; `logins` is the whole list of the ways (`writeSshLogins`). */
export async function updateSshUser(
  _parent: unknown,
  args: { id: string; input: SshUserFieldsInput },
  { db, masterKeyRing }: RequestContext
): Promise<SshUserView> {
  const id = readId(args.id)
  const { values, password, logins } = readSshUserUpdate(args.input)

  return await db.transaction().execute(async (trx) => {
    // ⚠️ Locked from this read to the commit, so that two updates of one user's ways take turns (see `writeSshLogins`).
    const stored = orNotFound(
      await trx.selectFrom('sshUser').select('idPasswordSecret').where('id', '=', id).forUpdate().executeTakeFirst()
    )

    if (logins !== undefined) await writeSshLogins(trx, masterKeyRing, id, logins)

    const row = await updateWithSecrets(
      trx,
      masterKeyRing,
      [{ column: 'idPasswordSecret', purpose: 'ssh_user.password', idSecret: stored.idPasswordSecret, value: password }],
      async (pointers) =>
        await trx
          .updateTable('sshUser')
          .set({ ...values, ...pointers, updatedAt: sql`now()` })
          .where('id', '=', id)
          .returningAll()
          .executeTakeFirstOrThrow()
    )

    return toSshUser(row)
  })
}

/** `Mutation.deleteSshUser`. A user a route jumps through is the database's restrict violation: `CONFLICT`. */
export async function deleteSshUser(_parent: unknown, args: { id: string }, { db }: RequestContext): Promise<boolean> {
  const id = readId(args.id)

  orNotFound(await db.deleteFrom('sshUser').where('id', '=', id).returning('id').executeTakeFirst())

  return true
}
