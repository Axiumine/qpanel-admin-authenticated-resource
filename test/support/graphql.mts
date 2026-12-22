import { createRequire } from 'node:module'

/**
 * `graphql` as Apollo and graphql-tools load it. `graphql` has a `development` export condition: Vite, which runs the tests,
 * takes that build, while Node takes the other for what is in `node_modules`. An error or a type built with the test's own
 * import is not an `instanceof` Apollo's class, so `unwrapResolverError` does not unwrap it. The service itself imports
 * `graphql` for types only, so it never meets this.
 */
export const { GraphQLError, GraphQLObjectType, graphql, valueFromAST } = createRequire(import.meta.url)(
  'graphql'
) as typeof import('graphql')
