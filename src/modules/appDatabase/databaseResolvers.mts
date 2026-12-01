import type { Database } from '@thedoctorweb_agency/qpanel-common/db/schema'
import { type Kysely, sql } from 'kysely'

import type { RequestContext } from '../../context.mts'
import { orNotFound, readId } from '../../input/id.mts'
import type { DbInstanceShape } from '../dbInstance/input.mts'
import { loadDbInstance } from '../dbInstance/resolvers.mts'
import { toSubdomain } from '../subdomain/model.mts'
import { readAppDatabaseName } from './input.mts'
import { type AppDatabaseView, toAppDatabase, toAppDatabaseUser } from './model.mts'
import { databaseSubdomainRows, userRows } from './query.mts'

/**
 * Inserts a database on an instance, whose engine and topology decide what a name is (`BAD_USER_INPUT`): the one write of a new
 * database. A name taken on the instance is the unique violation, `CONFLICT`.
 */
export async function insertAppDatabase(
  db: Kysely<Database>,
  instance: Pick<DbInstanceShape, 'engine' | 'topology'>,
  idDbInstance: string,
  rawName: string
) {
  const name = readAppDatabaseName(instance, rawName)

  return await db.insertInto('appDatabase').values({ idDbInstance, name }).returningAll().executeTakeFirstOrThrow()
}

/** The application database `id`, or `NOT_FOUND`. */
export async function loadAppDatabase(db: Kysely<Database>, id: string): Promise<AppDatabaseView> {
  return toAppDatabase(orNotFound(await db.selectFrom('appDatabase').selectAll().where('id', '=', id).executeTakeFirst()))
}

/**
 * `DbInstance.appDatabases`: the databases of the instance by name, each with its users and the subdomains that use it. **Three
 * statements for the whole list**, however many databases the instance has: the databases, then the users of all of them at once,
 * then their subdomains.
 */
export async function listAppDatabases(
  instance: { id: string },
  _args: unknown,
  { db }: RequestContext
): Promise<AppDatabaseView[]> {
  const rows = await db
    .selectFrom('appDatabase')
    .selectAll()
    .where('idDbInstance', '=', instance.id)
    .orderBy('name')
    .orderBy('id')
    .execute()
  const users = (
    await userRows(db)
      .where('appDatabase.idDbInstance', '=', instance.id)
      .orderBy((eb) => eb.fn('lower', ['appDatabaseUser.username']))
      .orderBy('appDatabaseUser.id')
      .execute()
  ).map(toAppDatabaseUser)
  const links = await databaseSubdomainRows(db).where('appDatabase.idDbInstance', '=', instance.id).execute()

  return rows.map((row) => ({
    ...toAppDatabase(row),
    users: users.filter((user) => user.idAppDatabase === row.id),
    subdomains: links.filter((link) => link.idAppDatabase === row.id).map((link) => toSubdomain(link, link.domainName))
  }))
}

/** `AppDatabase.instance`: the instance with its nodes, read only when the query asks for it. */
export async function instanceOfDatabase(database: { idDbInstance: string }, _args: unknown, { db }: RequestContext) {
  return await loadDbInstance(db, database.idDbInstance)
}

/**
 * `Mutation.createAppDatabase`. The instance must exist (`NOT_FOUND`: it is the parent), and its engine and topology decide what a
 * name is (`BAD_USER_INPUT`). A name taken on the instance is the database's unique violation, `CONFLICT`.
 */
export async function createAppDatabase(
  _parent: unknown,
  args: { input: { idDbInstance: string; name: string } },
  { db }: RequestContext
): Promise<AppDatabaseView> {
  const idDbInstance = readId(args.input.idDbInstance)
  const instance = orNotFound(
    await db.selectFrom('dbInstance').select(['engine', 'topology']).where('id', '=', idDbInstance).executeTakeFirst()
  )

  return toAppDatabase(await insertAppDatabase(db, instance, idDbInstance, args.input.name))
}

/**
 * `Mutation.updateAppDatabase`: renames it. The name is checked against the engine and the topology of the database's instance, read
 * first and with no transaction: the engine never changes, and a change of topology does not look at the databases the instance has.
 * `updated_at` is always set (see `updateRegistrar`). A `null` name is as blank as `''`.
 */
export async function updateAppDatabase(
  _parent: unknown,
  args: { id: string; input: { name?: string | null } },
  { db }: RequestContext
): Promise<AppDatabaseView> {
  const id = readId(args.id)
  const current = orNotFound(
    await db
      .selectFrom('appDatabase')
      .innerJoin('dbInstance', 'dbInstance.id', 'appDatabase.idDbInstance')
      .select(['dbInstance.engine', 'dbInstance.topology'])
      .where('appDatabase.id', '=', id)
      .executeTakeFirst()
  )
  const { name } = args.input
  const values = name === undefined ? {} : { name: readAppDatabaseName(current, name ?? '') }
  const row = await db
    .updateTable('appDatabase')
    .set({ ...values, updatedAt: sql`now()` })
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirstOrThrow()

  return toAppDatabase(row)
}

/** `Mutation.deleteAppDatabase`: its users go with it, with their secrets and their links. */
export async function deleteAppDatabase(_parent: unknown, args: { id: string }, { db }: RequestContext): Promise<boolean> {
  const id = readId(args.id)

  orNotFound(await db.deleteFrom('appDatabase').where('id', '=', id).returning('id').executeTakeFirst())

  return true
}
