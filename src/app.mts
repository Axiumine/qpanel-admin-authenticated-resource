import { ApolloServer } from '@apollo/server'
import depthLimit from 'graphql-depth-limit'
import Koa from 'koa'

import type { AppDeps, RequestContext } from './context.mts'
import { AppError } from './errors/appError.mts'
import { createFormatError } from './errors/format.mts'
import { createErrorHandler } from './errors/handler.mts'
import type { GraphQLModule } from './graphql/module.mts'
import { buildSchema } from './graphql/schema.mts'
import { singleRootField } from './graphql/singleRootField.mts'
import { createHealthMiddleware } from './health/health.mts'
import { createGraphqlRoute } from './http/graphqlRoute.mts'

/** The deepest selection a query may nest. Domain screens are shallow; a deeper query is an attack or a bug. */
export const MAX_QUERY_DEPTH = 10

/** The most selections one operation may make, a fragment's counted every time it is spread. The SPA's largest makes under 50. */
export const MAX_RECURSIVE_SELECTIONS = 1000

/** The most tokens a document may hold. The SPA's longest has under 100, the introspection query a few hundred. */
export const MAX_QUERY_TOKENS = 5000

export interface AppOptions {
  readonly modules: readonly GraphQLModule[]
  /** `NODE_ENV` is `development` or `test`: introspection is on. Otherwise it is off. */
  readonly introspection: boolean
  /** `TRUST_PROXY=1`: the client address comes from `X-Forwarded-For`. */
  readonly trustProxy: boolean
  /** How long a health probe may take (tests shorten it). */
  readonly healthTimeoutMs?: number
}

export interface App {
  readonly koa: Koa
  readonly apollo: ApolloServer<RequestContext>
}

/**
 * The Koa application: the error handler first, so it frames everything below it, then `/health`, then the GraphQL
 * route, then a `NOT_FOUND` for any other path. No landing page plugin: a GET never reaches Apollo (the route is POST only). Apollo is started here, because its Koa middleware needs a started server.
 * Call `apollo.stop()` when the process ends.
 */
export async function createApp(deps: AppDeps, options: AppOptions): Promise<App> {
  const apollo = new ApolloServer<RequestContext>({
    schema: buildSchema(options.modules),
    csrfPrevention: true,
    // The process lifecycle is src/index.mts's: Apollo's own SIGINT/SIGTERM handlers would re-raise the signal behind its back.
    stopOnTerminationSignals: false,
    introspection: options.introspection,
    includeStacktraceInErrorResponses: false,
    // ⚠️ graphql-depth-limit walks a fragment again at every spread, synchronously and with no memory: a few hundred bytes of
    // fragments that spread each other would hold the event loop for hours, and an unknown or cyclic one makes it throw. With a
    // recursion limit set, Apollo runs `validationRules` only on a document that passed it and graphql's own rules. The token
    // limit bounds what is left: how many operations one document can make the depth rule walk.
    maxRecursiveSelections: MAX_RECURSIVE_SELECTIONS,
    parseOptions: { maxLexicalTokens: MAX_QUERY_TOKENS },
    validationRules: [depthLimit(MAX_QUERY_DEPTH), singleRootField],
    formatError: createFormatError(deps.report)
  })

  await apollo.start()

  const koa = new Koa()

  koa.proxy = options.trustProxy
  // ⚠️ The one address nginx appended, the last of `X-Forwarded-For`: the ones before it are what the client wrote. Without a limit
  // Koa takes the first, and a caller picks the address that is written to the audit rows and counted by the rate limits.
  koa.maxIpsCount = 1
  koa.on('error', deps.report)
  koa.use(createErrorHandler(deps.report))
  koa.use(createHealthMiddleware(deps, options.healthTimeoutMs))
  koa.use(createGraphqlRoute(apollo, deps))
  koa.use(() => {
    throw new AppError('NOT_FOUND')
  })

  return { koa, apollo }
}
