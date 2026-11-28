import type { GraphQLModule } from '../../graphql/module.mts'
import { resolvers } from './resolvers.mts'
import { typeDefs } from './typeDefs.mts'

export const auditModule: GraphQLModule = { name: 'audit', typeDefs, resolvers }
