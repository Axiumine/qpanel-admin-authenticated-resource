import { makeExecutableSchema } from '@graphql-tools/schema'
import type { GraphQLSchema } from 'graphql'

import { BASE_TYPE_DEFS } from './base.mts'
import { ENUM_RESOLVERS } from './enums.mts'
import type { GraphQLModule } from './module.mts'

/** The executable schema: the base roots and enums plus every module's type definitions and resolvers, merged. */
export function buildSchema(modules: readonly GraphQLModule[]): GraphQLSchema {
  return makeExecutableSchema({
    typeDefs: [BASE_TYPE_DEFS, ...modules.map((module) => module.typeDefs)],
    resolvers: [ENUM_RESOLVERS, ...modules.map((module) => module.resolvers)]
  })
}
