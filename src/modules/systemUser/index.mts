import type { GraphQLModule } from '../../graphql/module.mts'
import { resolvers } from './resolvers.mts'
import { typeDefs } from './typeDefs.mts'

export const systemUserModule: GraphQLModule = { name: 'systemUser', typeDefs, resolvers }
