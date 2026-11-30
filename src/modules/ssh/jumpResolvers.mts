import type { RequestContext } from '../../context.mts'
import { readId } from '../../input/id.mts'
import { passes, routeVias } from './routes.mts'

export interface SshJumpUserView {
  readonly idUser: string
  readonly username: string
  readonly idServer: string
  readonly serverName: string
  readonly datacenterName: string
}

/**
 * `Query.sshJumpUsers`: what the picker of an endpoint offers, which is what `setSshEndpoint` takes. By server name (ignoring
 * case), then username; ties by id.
 */
export async function listSshJumpUsers(
  _parent: unknown,
  args: { idServer: string },
  { db }: RequestContext
): Promise<SshJumpUserView[]> {
  const idServer = readId(args.idServer).toLowerCase()
  const [users, vias] = await Promise.all([
    db
      .selectFrom('sshUser')
      .innerJoin('sshAccess', 'sshAccess.idServer', 'sshUser.idServer')
      .innerJoin('server', 'server.id', 'sshUser.idServer')
      .innerJoin('datacenter', 'datacenter.id', 'server.idDatacenter')
      .select([
        'sshUser.id as idUser',
        'sshUser.username',
        'sshUser.idServer',
        'server.name as serverName',
        'datacenter.name as datacenterName'
      ])
      .orderBy((eb) => eb.fn('lower', ['server.name']))
      .orderBy('server.id')
      .orderBy((eb) => eb.fn('lower', ['sshUser.username']))
      .orderBy('sshUser.id')
      .execute(),
    routeVias(db)
  ])

  return users.filter((user) => !passes(vias, user.idServer, idServer))
}
