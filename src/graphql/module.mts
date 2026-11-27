import type { IResolvers } from '@graphql-tools/utils'

import type { RequestContext } from '../context.mts'

/**
 * One domain module: a slice of the schema and the resolvers that answer it. Every domain of qPanel (clients, domains,
 * datacenters, secrets, statistics) is one of these, in `src/modules/<name>/`, registered in `src/graphql/modules.mts`.
 *
 * - `typeDefs` is SDL. It declares the module's own types and **extends** the roots: `extend type Query { ... }`, and
 *   `extend type Mutation { ... }` for writes. The base schema (`src/graphql/base.mts`) owns the root types, so no module
 *   declares `type Query` itself.
 * - `resolvers` is the graphql-tools resolver map. Every resolver receives a `RequestContext` as its third argument.
 */
export interface GraphQLModule {
  /** The folder name; shown in nothing the client sees, and used by tests to name what failed. */
  readonly name: string
  readonly typeDefs: string
  readonly resolvers: IResolvers<unknown, RequestContext>
}
