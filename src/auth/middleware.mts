import type Koa from 'koa'

import type { AppDeps, AuthSession } from '../context.mts'
import { authenticate } from './authenticate.mts'

/** What this service keeps on `ctx.state`. */
export interface AppState {
  session?: AuthSession
}

/**
 * Authenticates the request and leaves the session on `ctx.state.session`, or throws the `AppError` the error handler
 * answers. It runs before the body is read: a request without a valid token never costs a parse.
 */
export function createAuthMiddleware(deps: Pick<AppDeps, 'redis' | 'keys'>): Koa.Middleware<AppState> {
  return async (ctx, next) => {
    ctx.state.session = await authenticate(deps.redis, deps.keys, ctx.get('authorization'))
    await next()
  }
}
