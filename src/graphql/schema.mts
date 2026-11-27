import { makeExecutableSchema } from '@graphql-tools/schema'
import type { GraphQLSchema } from 'graphql'

import { BASE_TYPE_DEFS } from './base.mts'
import type { GraphQLModule } from './module.mts'

/** The executable schema: the base roots plus every module's type definitions and resolvers, merged. */
export function buildSchema(modules: readonly GraphQLModule[]): GraphQLSchema {
  return makeExecutableSchema({
    typeDefs: [BASE_TYPE_DEFS, ...modules.map((module) => module.typeDefs)],
    resolvers: modules.map((module) => module.resolvers)
  })
}
