import type { Database } from '@axiumine/qpanel-common/db/schema'
import type { Kysely } from 'kysely'

import type { RequestContext } from '../../context.mts'
import { orNotFound, readId } from '../../input/id.mts'
import { readSshAddresses, type SshAddressInput } from './input.mts'
import type { SshAddressView } from './model.mts'

/** The other addresses of a server, in their order. */
async function addressesOfServer(db: Kysely<Database>, idServer: string): Promise<SshAddressView[]> {
  return await db
    .selectFrom('sshAddress')
    .select(['id', 'label', 'host', 'port'])
    .where('idServer', '=', idServer)
    .orderBy('position')
    .execute()
}

/** `Server.sshAddresses`. */
export async function listSshAddresses(
  server: { id: string },
  _args: unknown,
  { db }: RequestContext
): Promise<SshAddressView[]> {
  return await addressesOfServer(db, server.id)
}

/**
 * `Mutation.setSshAddresses`: the list is replaced, the old rows deleted and the new ones inserted. The addresses hang on the
 * SSH endpoint, so a server with none answers `NOT_FOUND`. The endpoint's row is held to the commit: two writes of one list take
 * turns, and the endpoint cannot go in between.
 */
export async function setSshAddresses(
  _parent: unknown,
  args: { idServer: string; addresses: readonly SshAddressInput[] },
  { db }: RequestContext
): Promise<SshAddressView[]> {
  const idServer = readId(args.idServer)
  const addresses = readSshAddresses(args.addresses)

  return await db.transaction().execute(async (trx) => {
    orNotFound(
      await trx.selectFrom('sshAccess').select('idServer').where('idServer', '=', idServer).forUpdate().executeTakeFirst()
    )
    await trx.deleteFrom('sshAddress').where('idServer', '=', idServer).execute()

    // `values ()` is not SQL.
    if (addresses.length === 0) return []

    await trx
      .insertInto('sshAddress')
      .values(addresses.map((address, position) => ({ ...address, idServer, position })))
      .execute()

    return await addressesOfServer(trx, idServer)
  })
}
