import type { DbEngine } from '@thedoctorweb_agency/qpanel-common/db/schema'

import type { RequestContext } from '../../context.mts'
import { readId } from '../../input/id.mts'
import { type ClientStatsView, readClientStats } from './client.mts'
import { type EngineStatsView, readEngineStats } from './engine.mts'
import { type GlobalStatsView, readGlobalStats } from './global.mts'

/** `Query.globalStats`: the dashboard's figures. Reading them writes nothing, not even an audit row. */
export function globalStats(_parent: unknown, _args: unknown, { db, now }: RequestContext): Promise<GlobalStatsView> {
  return readGlobalStats(db, now())
}

/** `Query.clientStats(id)`: `NOT_FOUND` for an id that is not a client's. */
export function clientStats(_parent: unknown, args: { id: string }, { db, now }: RequestContext): Promise<ClientStatsView> {
  return readClientStats(db, now(), readId(args.id))
}

/** `Query.engineStats(engine)`: the GraphQL enum maps to the stored value (`POSTGRES` to `'postgres'`) before the resolver runs. */
export function engineStats(_parent: unknown, args: { engine: DbEngine }, { db }: RequestContext): Promise<EngineStatsView> {
  return readEngineStats(db, args.engine)
}

export const resolvers = { Query: { globalStats, clientStats, engineStats } }
