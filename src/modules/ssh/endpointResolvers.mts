import type { Database } from '@thedoctorweb_agency/qpanel-common/db/schema'
import { type Kysely, sql } from 'kysely'

import type { RequestContext } from '../../context.mts'
import { AppError } from '../../errors/appError.mts'
import { orBadReference, orNotFound, readId } from '../../input/id.mts'
import { readSshEndpoint, type SshEndpointInput } from './input.mts'
import { type SshEndpointView, type SshHopView, toSshEndpoint } from './model.mts'
import { jumpRoute, passes, routeVias } from './routes.mts'

/**
 * The key of the PostgreSQL advisory lock every write of an endpoint holds until its transaction ends. Whether a jump makes a
 * loop, and whether an endpoint is jumped through, are questions about other rows: two writes must not answer them at once.
 */
export const SSH_ROUTE_LOCK_KEY = 4_143_000_001

async function lockRoutes(trx: Kysely<Database>): Promise<void> {
  await sql`select pg_advisory_xact_lock(${SSH_ROUTE_LOCK_KEY})`.execute(trx)
}

/**
 * `BAD_USER_INPUT` unless the server can be reached through this user: the user exists, their server has an endpoint, and the
 * route to that server does not pass the one being written (which refuses a jump through the server itself as well).
 */
async function requireJump(trx: Kysely<Database>, idServer: string, idJumpUser: string): Promise<void> {
  const jump = orBadReference(
    await trx
      .selectFrom('sshUser')
      .innerJoin('sshAccess', 'sshAccess.idServer', 'sshUser.idServer')
      .select('sshUser.idServer')
      .where('sshUser.id', '=', idJumpUser)
      .executeTakeFirst()
  )

  if (passes(await routeVias(trx), jump.idServer, idServer)) throw new AppError('BAD_USER_INPUT')
}

/** `Server.sshEndpoint`, read for the server the query asks it of. */
export async function getSshEndpoint(
  server: { id: string },
  _args: unknown,
  { db }: RequestContext
): Promise<SshEndpointView | null> {
  const row = await db.selectFrom('sshAccess').selectAll().where('idServer', '=', server.id).executeTakeFirst()

  return row === undefined ? null : toSshEndpoint(row)
}

/** `SshEndpoint.jumps`. */
export async function listSshJumps(
  endpoint: { idJumpUser: string | null },
  _args: unknown,
  { db }: RequestContext
): Promise<SshHopView[]> {
  return await jumpRoute(db, endpoint.idJumpUser)
}

/** `Mutation.setSshEndpoint`: the server's one endpoint, inserted or written over, every column. */
export async function setSshEndpoint(
  _parent: unknown,
  args: { idServer: string; input: SshEndpointInput },
  { db }: RequestContext
): Promise<SshEndpointView> {
  // Lower case, as PostgreSQL answers ids: the loop check compares them in this process.
  const idServer = readId(args.idServer).toLowerCase()
  const values = readSshEndpoint(args.input)

  return await db.transaction().execute(async (trx) => {
    await lockRoutes(trx)
    orNotFound(await trx.selectFrom('server').select('id').where('id', '=', idServer).executeTakeFirst())

    if (values.idJumpUser !== null) await requireJump(trx, idServer, values.idJumpUser)

    const row = await trx
      .insertInto('sshAccess')
      .values({ ...values, idServer })
      .onConflict((conflict) => conflict.column('idServer').doUpdateSet({ ...values, updatedAt: sql`now()` }))
      .returningAll()
      .executeTakeFirstOrThrow()

    return toSshEndpoint(row)
  })
}

/** `Mutation.deleteSshEndpoint`. An endpoint a route jumps through stays (`CONFLICT`): the route would lead nowhere. */
export async function deleteSshEndpoint(_parent: unknown, args: { idServer: string }, { db }: RequestContext): Promise<boolean> {
  const idServer = readId(args.idServer)

  return await db.transaction().execute(async (trx) => {
    await lockRoutes(trx)

    const through = await trx
      .selectFrom('sshAccess')
      .innerJoin('sshUser', 'sshUser.id', 'sshAccess.idJumpUser')
      .select('sshAccess.idServer')
      .where('sshUser.idServer', '=', idServer)
      .executeTakeFirst()

    if (through !== undefined) throw new AppError('CONFLICT')

    orNotFound(await trx.deleteFrom('sshAccess').where('idServer', '=', idServer).returning('idServer').executeTakeFirst())

    return true
  })
}
