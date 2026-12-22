import type { Database } from '@axiumine/qpanel-common/db/schema'
import type { Kysely } from 'kysely'

import { type SshHopView, toKnockPorts } from './model.mts'

/** For each server with an endpoint, the server its route comes through, or `null` when it is reached directly. */
export type RouteVias = ReadonlyMap<string, string | null>

export async function routeVias(db: Kysely<Database>): Promise<RouteVias> {
  const rows = await db
    .selectFrom('sshAccess')
    .leftJoin('sshUser', 'sshUser.id', 'sshAccess.idJumpUser')
    .select(['sshAccess.idServer', 'sshUser.idServer as via'])
    .execute()

  return new Map(rows.map((row) => [row.idServer, row.via]))
}

/**
 * `true` when the route to `from` is `through` or passes it. A server already seen ends the walk: the service refuses a loop, so
 * only rows written around it could make one.
 */
export function passes(vias: RouteVias, from: string, through: string): boolean {
  const seen = new Set<string>()
  let at = from

  while (!seen.has(at)) {
    if (at === through) return true

    seen.add(at)
    // The end of a route stays where it is, which has been seen.
    at = vias.get(at) ?? at
  }

  return false
}

/** The user of a hop with their server and its endpoint, or `undefined`. */
async function readHop(db: Kysely<Database>, idUser: string) {
  return await db
    .selectFrom('sshUser')
    .innerJoin('server', 'server.id', 'sshUser.idServer')
    .innerJoin('sshAccess', 'sshAccess.idServer', 'sshUser.idServer')
    .select([
      'sshUser.id as idUser',
      'sshUser.username',
      'sshUser.idServer',
      'server.name as serverName',
      'sshAccess.host',
      'sshAccess.port',
      'sshAccess.knockSequence',
      'sshAccess.knockCloseSequence',
      'sshAccess.knockDelayMs',
      'sshAccess.idJumpUser'
    ])
    .where('sshUser.id', '=', idUser)
    .executeTakeFirst()
}

/**
 * Where this user's key files are, for the keys and shared identities that say it: their own keys by label (ignoring case), then
 * id, then their identities in the same order. A file named twice is named once.
 */
async function keyLocations(db: Kysely<Database>, idSshUser: string): Promise<string[]> {
  const own = await db
    .selectFrom('sshKey')
    .select('location')
    .where('idSshUser', '=', idSshUser)
    .where('location', 'is not', null)
    .orderBy((eb) => eb.fn('lower', ['label']))
    .orderBy('id')
    .$narrowType<{ location: string }>()
    .execute()
  const shared = await db
    .selectFrom('sshUserIdentity')
    .innerJoin('sshIdentity', 'sshIdentity.id', 'sshUserIdentity.idSshIdentity')
    .select('sshIdentity.location')
    .where('sshUserIdentity.idSshUser', '=', idSshUser)
    .where('sshIdentity.location', 'is not', null)
    .orderBy((eb) => eb.fn('lower', ['sshIdentity.label']))
    .orderBy('sshIdentity.id')
    .$narrowType<{ location: string }>()
    .execute()

  return [...new Set([...own, ...shared].map(({ location }) => location))]
}

/**
 * The hosts passed through to reach a server whose endpoint jumps through `idJumpUser`, the one reached directly first. Three
 * statements a hop. A hop with no endpoint, or a server already passed, ends the walk: this service writes neither.
 */
export async function jumpRoute(db: Kysely<Database>, idJumpUser: string | null): Promise<SshHopView[]> {
  const route: SshHopView[] = []
  const passed = new Set<string>()
  let next = idJumpUser

  while (next !== null) {
    const hop = await readHop(db, next)

    if (hop === undefined || passed.has(hop.idServer)) break

    const { idJumpUser: further, knockSequence, knockCloseSequence, ...rest } = hop

    passed.add(hop.idServer)
    route.unshift({
      ...rest,
      keyLocations: await keyLocations(db, hop.idUser),
      knockSequence: toKnockPorts(knockSequence),
      knockCloseSequence: toKnockPorts(knockCloseSequence)
    })
    next = further
  }

  return route
}
