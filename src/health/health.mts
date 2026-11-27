import type { Database } from '@thedoctorweb_agency/qpanel-common/db/schema'
import type Koa from 'koa'
import { type Kysely, sql } from 'kysely'

import type { AppDeps } from '../context.mts'

export const HEALTH_PATH = '/health'

/** How long a probe may take before it counts as failed. A probe that hangs must not hang the health endpoint. */
export const DEFAULT_PROBE_TIMEOUT_MS = 2000

export interface HealthReport {
  readonly status: 'ok' | 'unavailable'
  readonly redis: boolean
  readonly postgres: boolean
}

/** Runs one probe: `true` when it resolves in time, `false` when it rejects, throws or runs past `timeoutMs`. */
function passes(probe: () => Promise<unknown>, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs)

    Promise.resolve()
      .then(probe)
      .then(
        () => resolve(true),
        () => resolve(false)
      )
      .finally(() => clearTimeout(timer))
  })
}

/**
 * The state of the two datastores: a Redis `PING` and a PostgreSQL `SELECT 1`, both as the roles the service really runs
 * as, so a revoked grant or a changed password shows here before it shows in a request. Nothing about a failure is
 * reported but which store failed: never an error message (a driver's quotes the host and sometimes the user).
 */
export async function checkHealth(
  deps: Pick<AppDeps, 'redis' | 'db'>,
  timeoutMs: number = DEFAULT_PROBE_TIMEOUT_MS
): Promise<HealthReport> {
  const [redis, postgres] = await Promise.all([
    passes(() => deps.redis.ping(), timeoutMs),
    passes(() => selectOne(deps.db), timeoutMs)
  ])

  return { status: redis && postgres ? 'ok' : 'unavailable', redis, postgres }
}

/** `SELECT 1` on the pool. Also the boot probe of the database. */
export function selectOne(db: Kysely<Database>): Promise<unknown> {
  return sql`select 1`.execute(db)
}

/**
 * `GET /health`, outside GraphQL and unauthenticated: the edge and the process supervisor ask it, and neither has a token.
 * `200` with `status: 'ok'`, or `503` with `status: 'unavailable'`. Any other method on the path is `405`, and any other path
 * falls through.
 */
export function createHealthMiddleware(deps: Pick<AppDeps, 'redis' | 'db'>, timeoutMs?: number): Koa.Middleware {
  return async (ctx, next) => {
    if (ctx.path !== HEALTH_PATH) return next()

    if (ctx.method !== 'GET') {
      ctx.status = 405
      ctx.set('Allow', 'GET')
      return
    }

    const report = await checkHealth(deps, timeoutMs)

    ctx.status = report.status === 'ok' ? 200 : 503
    ctx.set('Cache-Control', 'no-store')
    ctx.body = report
  }
}
