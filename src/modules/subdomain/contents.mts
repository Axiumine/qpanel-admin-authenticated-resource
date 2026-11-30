import type { Database, DbEngine } from '@thedoctorweb_agency/qpanel-common/db/schema'
import type { MasterKeyRing } from '@thedoctorweb_agency/qpanel-common/encryption/masterKeyRing'
import type { Kysely } from 'kysely'

import { AppError } from '../../errors/appError.mts'
import { orBadReference } from '../../input/id.mts'
import { insertAppDatabase } from '../appDatabase/databaseResolvers.mts'
import { databaseContext } from '../appDatabase/query.mts'
import { insertAppDatabaseUser } from '../appDatabase/userResolvers.mts'
import { applyEngineRules } from '../dbAccount/input.mts'
import { requireServers } from '../server/query.mts'
import type { DatabaseTarget, SubdomainContents } from './input.mts'

/** `BAD_USER_INPUT` unless every one of these distinct ids names an application database user. One statement; none for no id. */
async function requireUsers(trx: Kysely<Database>, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return

  const rows = await trx.selectFrom('appDatabaseUser').select('id').where('id', 'in', ids).execute()

  if (rows.length < ids.length) throw new AppError('BAD_USER_INPUT')
}

/**
 * The database a new user goes in and its instance's engine: the one the input names, or the one made here for the user. An id that
 * names no database or no instance is `BAD_USER_INPUT`.
 */
async function databaseFor(trx: Kysely<Database>, target: DatabaseTarget): Promise<{ idAppDatabase: string; engine: DbEngine }> {
  if ('idAppDatabase' in target) {
    const { engine } = orBadReference(await databaseContext(trx, target.idAppDatabase))

    return { idAppDatabase: target.idAppDatabase, engine }
  }

  const { idDbInstance, name } = target.newDatabase
  const instance = orBadReference(
    await trx.selectFrom('dbInstance').select(['engine', 'topology']).where('id', '=', idDbInstance).executeTakeFirst()
  )
  const { id } = await insertAppDatabase(trx, instance, idDbInstance, name)

  return { idAppDatabase: id, engine: instance.engine }
}

/** The subdomain uses the user. */
async function link(trx: Kysely<Database>, idSubdomain: string, idAppDatabaseUser: string): Promise<void> {
  await trx.insertInto('subdomainAppDatabase').values({ idSubdomain, idAppDatabaseUser }).execute()
}

/**
 * Everything a new subdomain is given, written in the caller's transaction, so that all of it exists or none of it does: its
 * services, the links to existing users, and the new users (each with its database when that is new, its password stored by the
 * secret module, and its link). One statement at a time: a transaction has one connection.
 */
export async function createContents(
  trx: Kysely<Database>,
  ring: MasterKeyRing,
  idSubdomain: string,
  { services, idAppDatabaseUsers, newUsers }: SubdomainContents
): Promise<void> {
  await requireServers(trx, services)
  await requireUsers(trx, idAppDatabaseUsers)

  for (const service of services) {
    await trx
      .insertInto('service')
      .values({ ...service, idSubdomain })
      .execute()
  }

  for (const id of idAppDatabaseUsers) await link(trx, idSubdomain, id)

  for (const { target, write } of newUsers) {
    const { idAppDatabase, engine } = await databaseFor(trx, target)
    const values = applyEngineRules(engine, write.values, true)
    const { id } = await insertAppDatabaseUser(trx, ring, { ...values, idAppDatabase }, write.password)

    await link(trx, idSubdomain, id)
  }
}
