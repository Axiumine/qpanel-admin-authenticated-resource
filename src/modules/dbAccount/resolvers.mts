import type { Database, DbEngine } from '@thedoctorweb_agency/qpanel-common/db/schema'
import type { SecretPurpose } from '@thedoctorweb_agency/qpanel-common/encryption/secretCipher'
import { type Kysely, sql } from 'kysely'

import type { RequestContext } from '../../context.mts'
import { orNotFound, readId } from '../../input/id.mts'
import { createSecret, deleteSecret, replaceSecret } from '../secret/store.mts'
import {
  applyEngineRules,
  type DbAccountCreateInput,
  type DbAccountUpdateInput,
  readDbAccountCreate,
  readDbAccountUpdate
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
  const { values, password } = readDbAccountCreate(args.input)
  const instance = orNotFound(
    await db.selectFrom('dbInstance').select('engine').where('id', '=', idDbInstance).executeTakeFirst()
  )
  const checked = applyEngineRules(instance.engine, values, true)

  const row = await db.transaction().execute(async (trx) => {
    const idSecret = password === undefined ? null : await createSecret(trx, masterKeyRing, PASSWORD_PURPOSE, password)

    return await trx
      .insertInto('dbAccount')
      .values({ ...checked, idDbInstance, idSecret })
      .returningAll()
      .executeTakeFirstOrThrow()
  })

  return toDbAccount(row, instance.engine)
}

/**
 * What a password change does to the account's pointer, in the transaction that changes it: nothing for an absent password; for a
 * string, a new secret when the account has none (the pointer then names it) or the same row re-encrypted in place when it has one
 * (the pointer stays); for `null`, the pointer is cleared (the secret row is deleted after the account has stopped pointing at it).
 */
async function pointerAfter(
  trx: Kysely<Database>,
  ring: RequestContext['masterKeyRing'],
  idSecret: string | null,
  password: string | null | undefined
): Promise<{ idSecret?: string | null }> {
  if (password === undefined) return {}

  if (password === null) return idSecret === null ? {} : { idSecret: null }

  if (idSecret === null) return { idSecret: await createSecret(trx, ring, PASSWORD_PURPOSE, password) }

  await replaceSecret(trx, ring, { id: idSecret, purpose: PASSWORD_PURPOSE }, password)

  return {}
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
  const { values, password } = readDbAccountUpdate(args.input)

  return await db.transaction().execute(async (trx) => {
    const current = orNotFound(
      await trx
        .selectFrom('dbAccount')
        .innerJoin('dbInstance', 'dbInstance.id', 'dbAccount.idDbInstance')
        .select(['dbAccount.idSecret', 'dbInstance.engine'])
        .where('dbAccount.id', '=', id)
        .executeTakeFirst()
    )
    const checked = applyEngineRules(current.engine, values, false)
    const pointer = await pointerAfter(trx, masterKeyRing, current.idSecret, password)
    const row = await trx
      .updateTable('dbAccount')
      .set({ ...checked, ...pointer, updatedAt: sql`now()` })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow()

    if (password === null && current.idSecret !== null) await deleteSecret(trx, current.idSecret)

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
  Mutation: { createDbAccount, updateDbAccount, deleteDbAccount },
  DbInstance: { accounts: listDbAccounts }
}
