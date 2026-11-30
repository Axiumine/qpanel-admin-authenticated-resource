export const typeDefs = /* GraphQL */ `
  """
  A place the agency's servers run in: a provider's datacenter, an office, a rack at home. Each server is in one (servers), and a
  database instance names the datacenters its nodes are in.
  """
  type Datacenter {
    id: ID!
    name: String!

    """
    Who runs it (Hetzner, OVH, the agency itself).
    """
    provider: String

    """
    Where it is (fsn1, Milan, rack 3).
    """
    region: String
    notes: String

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
  One page of datacenters and how many match in all.
  """
  type DatacenterPage {
    items: [Datacenter!]!
    total: Int!
  }

  """
  What datacenters can be sorted by. Text is compared case-insensitively, and a datacenter with no provider or no region comes last.
  """
  enum DatacenterSortField {
    NAME
    PROVIDER
    REGION
    CREATED_AT
    UPDATED_AT
  }

  input DatacenterSort {
    field: DatacenterSortField!
    direction: SortDirection! = ASC
  }

  input DatacenterInput {
    """
    1 to 100 characters, unique.
    """
    name: String!

    """
    Up to 100 characters. Blank or null for none.
    """
    provider: String

    """
    Up to 100 characters. Blank or null for none.
    """
    region: String

    """
    Up to 10000 characters. Blank or null for none.
    """
    notes: String
  }

  """
  What updateDatacenter changes. A field that is absent stays as it is; provider, region and notes accept null (or a blank text) to clear the value.
  """
  input DatacenterUpdateInput {
    name: String
    provider: String
    region: String
    notes: String
  }

  extend type Query {
    """
    A page of datacenters. search matches the name, the provider and the region anywhere in them, ignoring case (% and _ match
    themselves); sort defaults to NAME ASC (see SortDirection); limit is 1 to 100; ties are broken by id, so pages are stable.
    Errors: BAD_USER_INPUT.
    """
    datacenters(search: String, sort: [DatacenterSort!], limit: Int = 25, offset: Int = 0): DatacenterPage!

    """
    One datacenter. Errors: NOT_FOUND.
    """
    datacenter(id: ID!): Datacenter!
  }

  extend type Mutation {
    """
    Errors: BAD_USER_INPUT (a field is refused), CONFLICT (the name is taken).
    """
    createDatacenter(input: DatacenterInput!): Datacenter!

    """
    Errors: NOT_FOUND, BAD_USER_INPUT, CONFLICT (the name is taken).
    """
    updateDatacenter(id: ID!, input: DatacenterUpdateInput!): Datacenter!

    """
    Answers true. Errors: NOT_FOUND, CONFLICT (a database instance still has a node in this datacenter, or it still has a server).
    """
    deleteDatacenter(id: ID!): Boolean!
  }
`
