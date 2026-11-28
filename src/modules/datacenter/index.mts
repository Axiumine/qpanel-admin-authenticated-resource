import type { GraphQLModule } from '../../graphql/module.mts'
import { resolvers } from './resolvers.mts'
import { typeDefs } from './typeDefs.mts'

export const datacenterModule: GraphQLModule = { name: 'datacenter', typeDefs, resolvers }
