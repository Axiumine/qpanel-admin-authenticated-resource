import type { Database } from '@thedoctorweb_agency/qpanel-common/db/schema'
import type { MasterKeyRing } from '@thedoctorweb_agency/qpanel-common/encryption/masterKeyRing'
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
import { type SshKeyView, type SshUserView, toSshUser } from './model.mts'
import { keysOfUsers } from './query.mts'

/**
 * `Server.sshUsers`: the server's users, by username (ignoring case), then id, each with its keys. Two statements for any number
 * of users, one for a server with none (`in ()` is not SQL).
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
  const keys = await keysOfUsers(db, ids)

  return rows.map((row) =>
    toSshUser(
      row,
      keys.filter((key) => key.idSshUser === row.id)
    )
  )
}

/** `SshUser.keys`. A user read through its server carries them; one that comes out of a mutation asks for its own. */
export async function listSshKeys(
  user: { id: string; keys?: readonly SshKeyView[] },
  _args: unknown,
  { db }: RequestContext
): Promise<readonly SshKeyView[]> {
  return user.keys ?? keysOfUsers(db, [user.id])
}

/** The user's row with their secrets and keys, in the caller's transaction. */
async function insertSshUser(
  trx: Kysely<Database>,
  ring: MasterKeyRing,
  idServer: string,
  { values, secrets, keys }: SshUserCreate
): Promise<SshUserView> {
  const idPasswordSecret = await storeNewPassword(trx, ring, 'ssh_user.password', secrets.password)
  const idOtpSecret = await storeNewPassword(trx, ring, 'ssh_user.otp', secrets.otp)
  const row = await trx
    .insertInto('sshUser')
    .values({ ...values, idServer, idPasswordSecret, idOtpSecret })
    .returningAll()
    .executeTakeFirstOrThrow()

  // One statement at a time: a transaction has one connection.
  for (const key of keys) await insertSshKey(trx, ring, row.id, key)

  return toSshUser(row)
}

/**
 * `Mutation.createSshUser`. The server must exist (`NOT_FOUND`: it is the parent). The user, their secrets and keys are one
 * transaction. A username taken on the server, or two keys with one label, is a unique violation: `CONFLICT`.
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

/** `Mutation.updateSshUser`: sets what the input names; each secret as `updateDbAccount`'s password. */
export async function updateSshUser(
  _parent: unknown,
  args: { id: string; input: SshUserFieldsInput },
  { db, masterKeyRing }: RequestContext
): Promise<SshUserView> {
  const id = readId(args.id)
  const { values, secrets } = readSshUserUpdate(args.input)

  return await db.transaction().execute(async (trx) => {
    // ⚠️ Locked from this read to the commit: the secret pointers decide what happens to the secrets (see `updateDbAccount`).
    const current = orNotFound(
      await trx
        .selectFrom('sshUser')
        .select(['idPasswordSecret', 'idOtpSecret'])
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst()
    )
    const row = await updateWithSecrets(
      trx,
      masterKeyRing,
      [
        {
          column: 'idPasswordSecret',
          purpose: 'ssh_user.password',
          idSecret: current.idPasswordSecret,
          value: secrets.password
        },
        { column: 'idOtpSecret', purpose: 'ssh_user.otp', idSecret: current.idOtpSecret, value: secrets.otp }
      ],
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
