/**
 * The root types of the schema. Domain modules extend them (`extend type Query`), and none redeclares them.
 *
 * ⚠️ **`type Mutation` is not here yet.** An object type with no fields fails schema validation, so the first domain
 * module that has a mutation adds `type Mutation` to this string in the same change, and every later module writes
 * `extend type Mutation`.
 */
export const BASE_TYPE_DEFS = /* GraphQL */ `
  type Query
`
