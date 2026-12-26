import type { Database } from '@axiumine/qpanel-common/db/schema'
import type { ExpressionBuilder, Kysely } from 'kysely'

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

/** The name of the ISO image a server names, as a subquery of the server row. */
function nameOfIsoImage(eb: ExpressionBuilder<Database, 'server' | 'datacenter'>) {
  return eb.selectFrom('isoImage').select('isoImage.name').whereRef('isoImage.id', '=', 'server.idIsoImage')
}

/** What the list orders by for the ISO image: its name in lower case, no value for a server with none. */
export function isoImageSort(eb: ExpressionBuilder<Database, 'server' | 'datacenter'>) {
  return eb.fn('lower', [nameOfIsoImage(eb)])
}

/** Whether the ISO image a server names matches a pattern. */
export function isoImageMatches(eb: ExpressionBuilder<Database, 'server' | 'datacenter'>, pattern: string) {
  return eb.exists(nameOfIsoImage(eb).where('isoImage.name', 'ilike', pattern))
}

/** What all the disks of a server hold together, in GB: no value for a server with no disk. */
export function diskTotalGb(eb: ExpressionBuilder<Database, 'server' | 'datacenter'>) {
  return eb
    .selectFrom('serverDisk')
    .select((disk) => disk.fn.sum('serverDisk.sizeGb').as('totalGb'))
    .whereRef('serverDisk.idServer', '=', 'server.id')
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
