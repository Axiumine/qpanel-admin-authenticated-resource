import type { Database } from '@axiumine/qpanel-common/db/schema'
import type { Kysely, NotNull } from 'kysely'

import { daysUntil } from '../../input/date.mts'
import { orNotFound } from '../../input/id.mts'
import { appDatabaseCounts, type AppDatabaseCountView } from './grid.mts'
import { readAll, readOne } from './sql.mts'
import { clientAppDatabases, clientCounts, clientRevenue } from './statements.mts'

export interface ClientStatsView {
  readonly domains: number
  readonly subdomains: number
  readonly services: number
  readonly notes: number
  readonly appDatabases: AppDatabaseCountView[]
  readonly yearlyCents: number
  readonly oneOffCents: number
  readonly nextExpiry: {
    readonly domainId: string
    readonly domainName: string
    readonly expiresOn: string
    readonly daysToExpiry: number
  } | null
}

/**
 * The figures of one client, `id` already read by `readId`. `NOT_FOUND` when there is no such client (the counts statement reads the
 * client row itself, so it answers nothing for a missing one). The statements are sent at once: for a missing client the others
 * answer empty, and nothing but the `NOT_FOUND` is read from them.
 *
 * The next expiry is the earliest `expires_on` of the client's public domains (a LAN website has none), **an expired one included** (a domain that has already
 * lapsed is the most urgent one): its `daysToExpiry` is negative then. Ties go to the lowest id.
 */
export async function readClientStats(db: Kysely<Database>, now: number, id: string): Promise<ClientStatsView> {
  const [counts, revenue, appDatabases, next] = await Promise.all([
    readAll(db, clientCounts(id)),
    readOne(db, clientRevenue(id)),
    readAll(db, clientAppDatabases(id)),
    db
      .selectFrom('domain')
      .select(['id', 'name', 'expiresOn'])
      .where('idClient', '=', id)
      .where('kind', '=', 'public')
      .$narrowType<{ expiresOn: NotNull }>()
      .orderBy('expiresOn')
      .orderBy('id')
      .limit(1)
      .executeTakeFirst()
  ])

  const found = orNotFound(counts[0])

  return {
    domains: Number(found.domains),
    subdomains: Number(found.subdomains),
    services: Number(found.services),
    notes: Number(found.notes),
    appDatabases: appDatabaseCounts(appDatabases),
    yearlyCents: Number(revenue.yearlyCents),
    oneOffCents: Number(revenue.oneOffCents),
    nextExpiry:
      next === undefined
        ? null
        : { domainId: next.id, domainName: next.name, expiresOn: next.expiresOn, daysToExpiry: daysUntil(next.expiresOn, now) }
  }
}
