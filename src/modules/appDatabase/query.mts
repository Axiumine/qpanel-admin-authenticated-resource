import type { Database } from '@thedoctorweb_agency/qpanel-common/db/schema'
import type { Kysely } from 'kysely'

/**
 * The users of application databases with the names of their database and instance, in one statement: the base of every read of a
 * user (`appDatabaseUser(id)`, a database's users, an instance's, a subdomain's, the write operations). The caller adds the `where`
 * and the order.
 */
export function userRows(db: Kysely<Database>) {
  return db
    .selectFrom('appDatabaseUser')
    .innerJoin('appDatabase', 'appDatabase.id', 'appDatabaseUser.idAppDatabase')
    .innerJoin('dbInstance', 'dbInstance.id', 'appDatabase.idDbInstance')
    .selectAll('appDatabaseUser')
    .select([
      'appDatabase.name as databaseName',
      'appDatabase.idDbInstance as idDbInstance',
      'dbInstance.name as instanceName',
      'dbInstance.engine as engine'
    ])
}

/** The database `id` with the name and engine of its instance: what a write to one of its users needs to know first. */
export async function databaseContext(db: Kysely<Database>, id: string) {
  return await db
    .selectFrom('appDatabase')
    .innerJoin('dbInstance', 'dbInstance.id', 'appDatabase.idDbInstance')
    .select([
      'appDatabase.name as databaseName',
      'appDatabase.idDbInstance as idDbInstance',
      'dbInstance.name as instanceName',
      'dbInstance.engine as engine'
    ])
    .where('appDatabase.id', '=', id)
    .executeTakeFirst()
}
