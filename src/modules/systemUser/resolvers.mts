import { sql } from 'kysely'

import type { RequestContext } from '../../context.mts'
import { orNotFound, readId } from '../../input/id.mts'
import { storeNewPassword, updateWithSecrets } from '../secret/store.mts'
import { readSystemUserCreate, readSystemUserUpdate, type SystemUserCreateInput, type SystemUserFieldsInput } from './input.mts'
import { type SystemUserView, toSystemUser } from './model.mts'

/** What the password of a system user is stored for (`SECRET_PURPOSES` of qpanel-common): part of what the ciphertext is bound to. */
const PURPOSE = 'system_user.password'

/** `Server.systemUsers`: the server's system users, by username (ignoring case), then id. */
export async function listSystemUsers(
  server: { id: string },
  _args: unknown,
  { db }: RequestContext
): Promise<SystemUserView[]> {
  const rows = await db
    .selectFrom('serverSystemUser')
    .selectAll()
    .where('idServer', '=', server.id)
    .orderBy((eb) => eb.fn('lower', ['username']))
    .orderBy('id')
    .execute()

  return rows.map(toSystemUser)
}

/**
 * `Mutation.createSystemUser`. The server must exist (`NOT_FOUND`: it is the parent). The user and the password are one
 * transaction. A username taken on the server is a unique violation: `CONFLICT`.
 */
export async function createSystemUser(
  _parent: unknown,
  args: { input: SystemUserCreateInput },
  { db, masterKeyRing }: RequestContext
): Promise<SystemUserView> {
  const idServer = readId(args.input.idServer)
  const { values, password } = readSystemUserCreate(args.input)

  orNotFound(await db.selectFrom('server').select('id').where('id', '=', idServer).executeTakeFirst())

  return await db.transaction().execute(async (trx) => {
    const idPasswordSecret = await storeNewPassword(trx, masterKeyRing, PURPOSE, password ?? undefined)
    const row = await trx
      .insertInto('serverSystemUser')
      .values({ ...values, idServer, idPasswordSecret })
      .returningAll()
      .executeTakeFirstOrThrow()

    return toSystemUser(row)
  })
}

/** `Mutation.updateSystemUser`: sets what the input names. */
export async function updateSystemUser(
  _parent: unknown,
  args: { id: string; input: SystemUserFieldsInput },
  { db, masterKeyRing }: RequestContext
): Promise<SystemUserView> {
  const id = readId(args.id)
  const { values, password } = readSystemUserUpdate(args.input)

  return await db.transaction().execute(async (trx) => {
    // ⚠️ Locked from this read to the commit: the secret pointer read here decides what happens to the secret.
    const stored = orNotFound(
      await trx.selectFrom('serverSystemUser').select('idPasswordSecret').where('id', '=', id).forUpdate().executeTakeFirst()
    )
    const row = await updateWithSecrets(
      trx,
      masterKeyRing,
      [{ column: 'idPasswordSecret', purpose: PURPOSE, idSecret: stored.idPasswordSecret, value: password }],
      async (pointers) =>
        await trx
          .updateTable('serverSystemUser')
          .set({ ...values, ...pointers, updatedAt: sql`now()` })
          .where('id', '=', id)
          .returningAll()
          .executeTakeFirstOrThrow()
    )

    return toSystemUser(row)
  })
}

/** `Mutation.deleteSystemUser`. Its password goes with it (the migration's `AFTER DELETE` trigger). */
export async function deleteSystemUser(_parent: unknown, args: { id: string }, { db }: RequestContext): Promise<boolean> {
  const id = readId(args.id)

  orNotFound(await db.deleteFrom('serverSystemUser').where('id', '=', id).returning('id').executeTakeFirst())

  return true
}

export const resolvers = {
  Server: { systemUsers: listSystemUsers },
  Mutation: { createSystemUser, updateSystemUser, deleteSystemUser }
}
