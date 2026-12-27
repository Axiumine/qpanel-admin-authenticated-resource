import type { Database } from '@axiumine/qpanel-common/db/schema'
import type { MasterKeyRing } from '@axiumine/qpanel-common/encryption/masterKeyRing'
import type { SecretPurpose } from '@axiumine/qpanel-common/encryption/secretCipher'
import { type Kysely, sql } from 'kysely'

import type { RequestContext } from '../../context.mts'
import { orNotFound, readId } from '../../input/id.mts'
import {
  applyEngineRules,
  type DbAccountUpdateInput,
  type DbAccountValues,
  readCredentialCreate,
  readCredentialUpdate
} from '../dbAccount/input.mts'
import { storeNewPassword, updateWithPassword } from '../secret/store.mts'
import { loadAppDatabase } from './databaseResolvers.mts'
import { type AppDatabaseUserView, type AppDatabaseView, toAppDatabaseUser } from './model.mts'
import { databaseContext, userRows } from './query.mts'

/** What the password of an application database user is stored for (`SECRET_PURPOSES` of qpanel-common): part of what the ciphertext is bound to. */
const PASSWORD_PURPOSE: SecretPurpose = 'app_database_user.password'

/** What `createAppDatabaseUser` receives: `authDatabase` is MongoDB's, `hostPattern` is MySQL's. */
export interface AppDatabaseUserInput {
  readonly idAppDatabase: string
  readonly username: string
  readonly authDatabase?: string | null
  readonly hostPattern?: string | null
  readonly roles?: readonly string[] | null
  readonly password?: string | null
  readonly notes?: string | null
}

/**
 * Inserts a user and stores its password, in the caller's transaction (the two commit or roll back together): the one write of a new
 * application database user. The values have passed `applyEngineRules`; the password goes to `src/modules/secret/` and nowhere else.
 */
export async function insertAppDatabaseUser(
  trx: Kysely<Database>,
  ring: MasterKeyRing,
  user: DbAccountValues & { readonly username: string; readonly idAppDatabase: string },
  password: string | undefined
) {
  const idSecret = await storeNewPassword(trx, ring, PASSWORD_PURPOSE, password)

  return await trx
    .insertInto('appDatabaseUser')
    .values({ ...user, idSecret })
    .returningAll()
    .executeTakeFirstOrThrow()
}

/** `AppDatabase.users`: the users of the database by username (ignoring case), then by id. Read only when the database was not read with its instance. */
export async function usersOfDatabase(
  database: { id: string; users?: readonly AppDatabaseUserView[] },
  _args: unknown,
  { db }: RequestContext
): Promise<readonly AppDatabaseUserView[]> {
  if (database.users !== undefined) return database.users

  const rows = await userRows(db)
    .where('appDatabaseUser.idAppDatabase', '=', database.id)
    .orderBy((eb) => eb.fn('lower', ['appDatabaseUser.username']))
    .orderBy('appDatabaseUser.id')
    .execute()

  return rows.map(toAppDatabaseUser)
}

/** `AppDatabaseUser.appDatabase`: its database, which answers its instance with the nodes. */
export async function databaseOfUser(
  user: { idAppDatabase: string },
  _args: unknown,
  { db }: RequestContext
): Promise<AppDatabaseView> {
  return await loadAppDatabase(db, user.idAppDatabase)
}

/** `Query.appDatabaseUser`: everything a connection panel needs, with the names of the database and the instance joined in. */
export async function getAppDatabaseUser(
  _parent: unknown,
  args: { id: string },
  { db }: RequestContext
): Promise<AppDatabaseUserView> {
  const row = await userRows(db).where('appDatabaseUser.id', '=', readId(args.id)).executeTakeFirst()

  return toAppDatabaseUser(orNotFound(row))
}

/**
 * `Mutation.createAppDatabaseUser`. The database must exist (`NOT_FOUND`: it is the parent), and its instance's engine decides which of
 * `authDatabase` (MongoDB's) and `hostPattern` (MySQL's, `%` by default) the user may have: `BAD_USER_INPUT` for a field the engine does
 * not have. A password is encrypted and stored with the user in one transaction (purpose `app_database_user.password`). A username taken
 * on the database is `CONFLICT`, and the password is rolled back with it.
 */
export async function createAppDatabaseUser(
  _parent: unknown,
  args: { input: AppDatabaseUserInput },
  { db, masterKeyRing }: RequestContext
): Promise<AppDatabaseUserView> {
  const idAppDatabase = readId(args.input.idAppDatabase)
  const { values, password } = readCredentialCreate(args.input)
  const context = orNotFound(await databaseContext(db, idAppDatabase))
  const checked = applyEngineRules(context.engine, values, true)
  const row = await db
    .transaction()
    .execute(async (trx) => await insertAppDatabaseUser(trx, masterKeyRing, { ...checked, idAppDatabase }, password))

  return toAppDatabaseUser({ ...row, ...context })
}

/**
 * `Mutation.updateAppDatabaseUser`: sets what the input names, in one transaction, with the same password rules as `updateDbAccount`
 * (absent leaves it, a string replaces it in place or stores the first, `null` removes it). A user stays in its database.
 */
export async function updateAppDatabaseUser(
  _parent: unknown,
  args: { id: string; input: DbAccountUpdateInput },
  { db, masterKeyRing }: RequestContext
): Promise<AppDatabaseUserView> {
  const id = readId(args.id)
  const { values, password } = readCredentialUpdate(args.input)

  return await db.transaction().execute(async (trx) => {
    // Locked from this read to the commit, as `updateDbAccount` locks its account, and for the same reason.
    const current = orNotFound(
      await userRows(trx).where('appDatabaseUser.id', '=', id).forUpdate('appDatabaseUser').executeTakeFirst()
    )
    const checked = applyEngineRules(current.engine, values, false)
    const row = await updateWithPassword(
      trx,
      masterKeyRing,
      { purpose: PASSWORD_PURPOSE, idSecret: current.idSecret },
      password,
      async (pointer) =>
        await trx
          .updateTable('appDatabaseUser')
          .set({ ...checked, ...pointer, updatedAt: sql`now()` })
          .where('id', '=', id)
          .returningAll()
          .executeTakeFirstOrThrow()
    )

    return toAppDatabaseUser({ ...current, ...row })
  })
}

/** `Mutation.deleteAppDatabaseUser`: its secret goes with it (the migration's `AFTER DELETE` trigger), and its links (`ON DELETE CASCADE`). */
export async function deleteAppDatabaseUser(_parent: unknown, args: { id: string }, { db }: RequestContext): Promise<boolean> {
  const id = readId(args.id)

  orNotFound(await db.deleteFrom('appDatabaseUser').where('id', '=', id).returning('id').executeTakeFirst())

  return true
}
