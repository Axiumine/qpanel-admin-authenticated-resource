import type { RequestContext } from '../../context.mts'
import { orNotFound, readId } from '../../input/id.mts'
import { type SubdomainView, toSubdomain } from '../subdomain/model.mts'
import { type AppDatabaseUserView, toAppDatabaseUser } from './model.mts'
import { databaseSubdomainRows, userRows } from './query.mts'

/**
 * `Subdomain.databaseUsers`: the application database users linked to the subdomain, with their database and instance names joined in
 * (**one statement**, however many there are), by instance, database and username.
 */
export async function databaseUsersOfSubdomain(
  subdomain: { id: string },
  _args: unknown,
  { db }: RequestContext
): Promise<AppDatabaseUserView[]> {
  const rows = await userRows(db)
    .innerJoin('subdomainAppDatabase', 'subdomainAppDatabase.idAppDatabaseUser', 'appDatabaseUser.id')
    .where('subdomainAppDatabase.idSubdomain', '=', subdomain.id)
    .orderBy((eb) => eb.fn('lower', ['dbInstance.name']))
    .orderBy('appDatabase.name')
    .orderBy((eb) => eb.fn('lower', ['appDatabaseUser.username']))
    .orderBy('appDatabaseUser.id')
    .execute()

  return rows.map(toAppDatabaseUser)
}

/** `AppDatabase.subdomains`: a database read as part of an instance carries them; any other reads its own (one statement). */
export async function subdomainsOfDatabase(
  database: { id: string; subdomains?: readonly SubdomainView[] },
  _args: unknown,
  { db }: RequestContext
): Promise<readonly SubdomainView[]> {
  if (database.subdomains !== undefined) return database.subdomains

  const rows = await databaseSubdomainRows(db).where('appDatabaseUser.idAppDatabase', '=', database.id).execute()

  return rows.map((row) => toSubdomain(row, row.domainName))
}

/** `AppDatabaseUser.subdomains`: the subdomains the user is linked to, by domain and label, each with its `fqdn` (one statement). */
export async function subdomainsOfUser(user: { id: string }, _args: unknown, { db }: RequestContext): Promise<SubdomainView[]> {
  const rows = await db
    .selectFrom('subdomainAppDatabase')
    .innerJoin('subdomain', 'subdomain.id', 'subdomainAppDatabase.idSubdomain')
    .innerJoin('domain', 'domain.id', 'subdomain.idDomain')
    .selectAll('subdomain')
    .select('domain.name as domainName')
    .where('subdomainAppDatabase.idAppDatabaseUser', '=', user.id)
    .orderBy('domain.name')
    .orderBy('subdomain.label')
    .orderBy('subdomain.id')
    .execute()

  return rows.map((row) => toSubdomain(row, row.domainName))
}

/**
 * `Mutation.linkSubdomainDatabaseUser`: the subdomain uses the user. **Idempotent**: linking twice is a no-op that answers `true` as
 * well. Both ids are the operation's own, so a malformed one, or one that names nothing, is `NOT_FOUND`.
 */
export async function linkSubdomainDatabaseUser(
  _parent: unknown,
  args: { idSubdomain: string; idAppDatabaseUser: string },
  { db }: RequestContext
): Promise<boolean> {
  const idSubdomain = readId(args.idSubdomain)
  const idAppDatabaseUser = readId(args.idAppDatabaseUser)

  orNotFound(await db.selectFrom('subdomain').select('id').where('id', '=', idSubdomain).executeTakeFirst())
  orNotFound(await db.selectFrom('appDatabaseUser').select('id').where('id', '=', idAppDatabaseUser).executeTakeFirst())
  await db
    .insertInto('subdomainAppDatabase')
    .values({ idSubdomain, idAppDatabaseUser })
    .onConflict((conflict) => conflict.columns(['idSubdomain', 'idAppDatabaseUser']).doNothing())
    .execute()

  return true
}

/**
 * `Mutation.unlinkSubdomainDatabaseUser`: answers `true` when it removed a link and `false` when there was none (never linked, already
 * unlinked, or an id that names nothing). A malformed id is `NOT_FOUND`.
 */
export async function unlinkSubdomainDatabaseUser(
  _parent: unknown,
  args: { idSubdomain: string; idAppDatabaseUser: string },
  { db }: RequestContext
): Promise<boolean> {
  const removed = await db
    .deleteFrom('subdomainAppDatabase')
    .where('idSubdomain', '=', readId(args.idSubdomain))
    .where('idAppDatabaseUser', '=', readId(args.idAppDatabaseUser))
    .returning('idSubdomain')
    .executeTakeFirst()

  return removed !== undefined
}
