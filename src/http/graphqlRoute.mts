import type { ApolloServer } from '@apollo/server'
import { koaMiddleware } from '@as-integrations/koa'
import { type ClientInfo, describeClient } from '@axiumine/qpanel-common/http/client'
import type Koa from 'koa'
import koaBodyparser from 'koa-bodyparser'
import compose from 'koa-compose'

import { type AppState, createAuthMiddleware } from '../auth/middleware.mts'
import type { AppDeps, RequestContext } from '../context.mts'
import { AppError } from '../errors/appError.mts'

/** Where the GraphQL endpoint answers. nginx maps the SPA's path onto it (parent `docs/architecture.md`, Phase 11). */
export const GRAPHQL_PATH = '/admin-authenticated-resource'

/**
 * The most a request body may hold. A GraphQL document of this service is a few KB; the one body that is big is a registrar's icon,
 * which travels as base64 inside the JSON (at most 128 KB of file, so about 171 KB of text).
 */
export const BODY_LIMIT = '256kb'

/**
 * The context of one operation: the request's session and caller, plus what the service holds. A request with no session never
 * gets here.
 */
export function buildContext(deps: AppDeps, state: AppState, client: ClientInfo): RequestContext {
  if (state.session === undefined) throw new AppError('UNAUTHENTICATED')

  return {
    session: state.session,
    db: deps.db,
    redis: deps.redis,
    keys: deps.keys,
    masterKeyRing: deps.masterKeyRing,
    now: deps.now,
    passwords: deps.passwords,
    mail: deps.mail,
    geocode: deps.geocode,
    client,
    report: deps.report
  }
}

/**
 * The GraphQL route, in the order a request meets it:
 *
 * 1. a method check: POST only (GET would also reach Apollo's own GET handling and its landing page);
 * 2. authentication, before the body is read;
 * 3. the JSON body parser, the one body type a GraphQL request has;
 * 4. Apollo, whose own failures (CSRF prevention, a body with no operation, a syntax error) are JSON too and pass through
 *    `formatError`, so they carry the fixed message of their code like every other error.
 *
 * Every other path falls through to the router's `NOT_FOUND`.
 */
export function createGraphqlRoute(apollo: ApolloServer<RequestContext>, deps: AppDeps): Koa.Middleware {
  const handle = compose<Koa.ParameterizedContext>([
    createAuthMiddleware(deps),
    koaBodyparser({ enableTypes: ['json'], jsonLimit: BODY_LIMIT }),
    koaMiddleware(apollo, {
      context: ({ ctx }) =>
        Promise.resolve(buildContext(deps, ctx.state as AppState, describeClient(ctx.ip, ctx.get('user-agent'))))
    })
  ])

  return async (ctx, next) => {
    if (ctx.path !== GRAPHQL_PATH) return next()

    if (ctx.method !== 'POST') throw new AppError('METHOD_NOT_ALLOWED')

    // Apollo's middleware calls its `next` when it is done: the route ends here, so that is not the router's.
    await handle(ctx, async () => undefined)
  }
}
