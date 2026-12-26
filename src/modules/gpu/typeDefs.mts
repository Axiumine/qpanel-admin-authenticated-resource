export const typeDefs = /* GraphQL */ `
  """
  A GPU model a server can have. The list is kept in the settings.
  """
  type Gpu {
    id: ID!

    """
    1 to 100 characters, unique ignoring case.
    """
    name: String!

    """
    ISO 8601, UTC.
    """
    createdAt: String!

    """
    ISO 8601, UTC.
    """
    updatedAt: String!
  }

  """
  One page of GPU models and how many match in all.
  """
  type GpuPage {
    items: [Gpu!]!
    total: Int!
  }

  """
  What GPU models can be sorted by. Text is compared case-insensitively.
  """
  enum GpuSortField {
    NAME
    CREATED_AT
    UPDATED_AT
  }

  input GpuSort {
    field: GpuSortField!
    direction: SortDirection! = ASC
  }

  """
  name is 1 to 100 characters, unique ignoring case.
  """
  input GpuInput {
    name: String!
  }

  extend type Query {
    """
    A page of GPU models. search matches the name anywhere in it, ignoring case (% and _ match themselves); sort defaults to
    NAME ASC (see SortDirection); limit is 1 to 100; ties are broken by id, so pages are stable. Errors: BAD_USER_INPUT.
    """
    gpus(search: String, sort: [GpuSort!], limit: Int = 25, offset: Int = 0): GpuPage!
  }

  extend type Mutation {
    """
    Errors: BAD_USER_INPUT (the name is refused), CONFLICT (the name is taken).
    """
    createGpu(input: GpuInput!): Gpu!

    """
    Renames the model, on every server that has it. Errors: NOT_FOUND, BAD_USER_INPUT, CONFLICT (the name is taken).
    """
    updateGpu(id: ID!, input: GpuInput!): Gpu!

    """
    Answers true. Errors: NOT_FOUND, CONFLICT (a server still has this model).
    """
    deleteGpu(id: ID!): Boolean!
  }
`
