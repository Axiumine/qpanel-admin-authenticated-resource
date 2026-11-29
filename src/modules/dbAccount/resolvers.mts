import type { DbEngine } from '@thedoctorweb_agency/qpanel-common/db/schema'
import type { SecretPurpose } from '@thedoctorweb_agency/qpanel-common/encryption/secretCipher'
import { sql } from 'kysely'

import type { RequestContext } from '../../context.mts'
import { orNotFound, readId } from '../../input/id.mts'
import { loadDbInstance } from '../dbInstance/resolvers.mts'
import { storeNewPassword, updateWithPassword } from '../secret/store.mts'
import {
  applyEngineRules,
  type DbAccountCreateInput,
  type DbAccountUpdateInput,
  readCredentialCreate,
  readCredentialUpdate
} from './input.mts'
import { type DbAccountView, toDbAccount } from './model.mts'

/** What the password of a management account is stored for (`SECRET_PURPOSES` of qpanel-common). It is part of what the ciphertext is bound to. */
const PASSWORD_PURPOSE: SecretPurpose = 'db_account.password'

/** `DbInstance.accounts`: the accounts of the instance, by username (ignoring case), then by id. Read only when the query asks for them. */
export async function listDbAccounts(
  instance: { id: string; engine: DbEngine },
  _args: unknown,
  { db }: RequestContext
): Promise<DbAccountView[]> {
  const rows = await db
    .selectFrom('dbAccount')
    .selectAll()
    .where('idDbInstance', '=', instance.id)
    .orderBy((eb) => eb.fn('lower', ['username']))
    .orderBy('id')
    .execute()

  return rows.map((row) => toDbAccount(row, instance.engine))
}

/** `Query.dbAccount`: one management account, answered as the instance's list answers it. */
export async function getDbAccount(_parent: unknown, args: { id: string }, { db }: RequestContext): Promise<DbAccountView> {
  const row = orNotFound(
    await db
      .selectFrom('dbAccount')
      .innerJoin('dbInstance', 'dbInstance.id', 'dbAccount.idDbInstance')
      .selectAll('dbAccount')
      .select('dbInstance.engine')
      .where('dbAccount.id', '=', readId(args.id))
      .executeTakeFirst()
  )

  return toDbAccount(row, row.engine)
}

/** `DbAccount.instance`: the account's instance with its nodes in order (what a connection string needs), read only when the query asks for it. */
export async function instanceOfAccount(account: { idDbInstance: string }, _args: unknown, { db }: RequestContext) {
  return await loadDbInstance(db, account.idDbInstance)
}

/**
 * `Mutation.createDbAccount`. The instance must exist (`NOT_FOUND`: it is the parent, as `addClientNote`'s client), and its engine decides
 * which of `authDatabase` and `hostPattern` the account may have (`BAD_USER_INPUT`). A password is encrypted and stored with the account
 * in one transaction: the account never points at a secret that is not there, and no secret is left with no account.
 */
export async function createDbAccount(
  _parent: unknown,
  args: { input: DbAccountCreateInput },
  { db, masterKeyRing }: RequestContext
): Promise<DbAccountView> {
  const idDbInstance = readId(args.input.idDbInstance)
  const { values, password } = readCredentialCreate(args.input)
  const instance = orNotFound(
    await db.selectFrom('dbInstance').select('engine').where('id', '=', idDbInstance).executeTakeFirst()
  )
  const checked = applyEngineRules(instance.engine, values, true)

  const row = await db.transaction().execute(async (trx) => {
    const idSecret = await storeNewPassword(trx, masterKeyRing, PASSWORD_PURPOSE, password)

    return await trx
      .insertInto('dbAccount')
      .values({ ...checked, idDbInstance, idSecret })
      .returningAll()
      .executeTakeFirstOrThrow()
  })

  return toDbAccount(row, instance.engine)
}

/**
 * `Mutation.updateDbAccount`: sets what the input names, in one transaction. The password: **absent** leaves it alone; a **string** is
 * encrypted and stored (a new secret when the account has none, the same row re-encrypted in place when it has one); **`null`** removes
 * it (the account stops pointing at the secret, then the secret row is deleted). `updated_at` is always set (see `updateRegistrar`).
 */
export async function updateDbAccount(
  _parent: unknown,
  args: { id: string; input: DbAccountUpdateInput },
  { db, masterKeyRing }: RequestContext
): Promise<DbAccountView> {
  const id = readId(args.id)
  const { values, password } = readCredentialUpdate(args.input)

  return await db.transaction().execute(async (trx) => {
    // ⚠️ The account stays locked from this read to the commit: its secret pointer decides what happens to the password, and a
    // second update that acted on the same pointer would leave a secret with no owner, or keep a password it was told to remove.
    const current = orNotFound(
      await trx
        .selectFrom('dbAccount')
        .innerJoin('dbInstance', 'dbInstance.id', 'dbAccount.idDbInstance')
        .select(['dbAccount.idSecret', 'dbInstance.engine'])
        .where('dbAccount.id', '=', id)
        .forUpdate('dbAccount')
        .executeTakeFirst()
    )
    const checked = applyEngineRules(current.engine, values, false)
    const row = await updateWithPassword(
      trx,
      masterKeyRing,
      { purpose: PASSWORD_PURPOSE, idSecret: current.idSecret },
      password,
      async (pointer) =>
        await trx
          .updateTable('dbAccount')
          .set({ ...checked, ...pointer, updatedAt: sql`now()` })
          .where('id', '=', id)
          .returningAll()
          .executeTakeFirstOrThrow()
    )

    return toDbAccount(row, current.engine)
  })
}

/** `Mutation.deleteDbAccount`: the account's secret goes with it (the migration's `AFTER DELETE` trigger). */
export async function deleteDbAccount(_parent: unknown, args: { id: string }, { db }: RequestContext): Promise<boolean> {
  const id = readId(args.id)

  orNotFound(await db.deleteFrom('dbAccount').where('id', '=', id).returning('id').executeTakeFirst())

  return true
}

export const resolvers = {
  Query: { dbAccount: getDbAccount },
  Mutation: { createDbAccount, updateDbAccount, deleteDbAccount },
  DbInstance: { accounts: listDbAccounts },
  DbAccount: { instance: instanceOfAccount }
}
