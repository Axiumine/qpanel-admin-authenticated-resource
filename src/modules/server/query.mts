import type { Database } from '@thedoctorweb_agency/qpanel-common/db/schema'
import type { Kysely } from 'kysely'

import { AppError } from '../../errors/appError.mts'
import { type ServerView, toServer } from './model.mts'

/** Every server with its datacenter, still to be narrowed and to have its columns chosen. */
export function serversWithDatacenter(db: Kysely<Database>) {
  return db.selectFrom('server').innerJoin('datacenter', 'datacenter.id', 'server.idDatacenter')
}

/** The columns of a server and its datacenter's name, the shape of `ServerRow`. */
export function serverRows(query: ReturnType<typeof serversWithDatacenter>) {
  return query.selectAll('server').select('datacenter.name as datacenterName')
}

/**
 * The servers of these ids by id, in one statement, for the services that name them. No statement for no id (`in ()` is not SQL).
 * The map answers `undefined` for a `null` key, which is a service with no server.
 */
export async function serversById(
  db: Kysely<Database>,
  ids: readonly string[]
): Promise<ReadonlyMap<string | null, ServerView>> {
  if (ids.length === 0) return new Map()

  const rows = await serverRows(serversWithDatacenter(db)).where('server.id', 'in', ids).execute()

  return new Map(rows.map((row) => [row.id, toServer(row)]))
}

/**
 * `BAD_USER_INPUT` unless every server these services name exists: a foreign key violation would say `CONFLICT`, which reads as
 * "still in use". One statement for any number of services, none when none of them names a server. Ids are compared as
 * PostgreSQL does, ignoring case.
 */
export async function requireServers(
  db: Kysely<Database>,
  services: readonly { readonly idServer?: string | null }[]
): Promise<void> {
  const ids = new Set(services.flatMap(({ idServer }) => (typeof idServer === 'string' ? [idServer.toLowerCase()] : [])))

  if (ids.size === 0) return

  const rows = await db
    .selectFrom('server')
    .select('id')
    .where('id', 'in', [...ids])
    .execute()

  if (rows.length < ids.size) throw new AppError('BAD_USER_INPUT')
}
