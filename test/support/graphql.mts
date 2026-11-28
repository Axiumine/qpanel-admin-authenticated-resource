import { createRequire } from 'node:module'

/**
 * `GraphQLError` of the `graphql` copy that Apollo and graphql-tools load. `graphql` 16 has no `exports` map, so Node
 * resolves it to its CommonJS build while Vite (which runs the tests) resolves an ES module build: an error built with
 * the test's own import is not an `instanceof` Apollo's class, and `unwrapResolverError` does not unwrap it. The service
 * itself imports `graphql` for types only, so it never meets this.
 */
export const { GraphQLError, GraphQLObjectType, graphql } = createRequire(import.meta.url)('graphql') as typeof import('graphql')
