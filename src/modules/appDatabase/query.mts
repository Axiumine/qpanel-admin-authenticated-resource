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

/**
 * The subdomains that use application databases, each row with the database it uses (`idAppDatabase`): a subdomain comes once for a
 * database, however many of its users it is linked to. By domain and label. The caller adds the `where`.
 */
export function databaseSubdomainRows(db: Kysely<Database>) {
  return db
    .selectFrom('subdomainAppDatabase')
    .innerJoin('appDatabaseUser', 'appDatabaseUser.id', 'subdomainAppDatabase.idAppDatabaseUser')
    .innerJoin('appDatabase', 'appDatabase.id', 'appDatabaseUser.idAppDatabase')
    .innerJoin('subdomain', 'subdomain.id', 'subdomainAppDatabase.idSubdomain')
    .innerJoin('domain', 'domain.id', 'subdomain.idDomain')
    .selectAll('subdomain')
    .select(['domain.name as domainName', 'appDatabaseUser.idAppDatabase'])
    .distinct()
    .orderBy('domain.name')
    .orderBy('subdomain.label')
    .orderBy('subdomain.id')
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
