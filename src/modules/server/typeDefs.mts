export const typeDefs = /* GraphQL */ `
  """
  A machine in a datacenter that services run on.
  """
  type Server {
    id: ID!
    idDatacenter: ID!
    datacenterName: String!

    """
    1 to 100 characters, unique within its datacenter, ignoring case.
    """
    name: String!
    notes: String

    """
    The public addresses of each family, in the order they were given, in canonical form. Empty for none.
    """
    publicIpv4: [String!]!
    publicIpv6: [String!]!

    """
    The private addresses of each family, in the same form.
    """
    privateIpv4: [String!]!
    privateIpv6: [String!]!

    """
    The floating addresses, IPv4 and IPv6 in one list, in the same form.
    """
    floatingIps: [String!]!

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
  One page of servers and how many match in all.
  """
  type ServerPage {
    items: [Server!]!
    total: Int!
  }

  """
  What servers can be sorted by. Text is compared case-insensitively.
  """
  enum ServerSortField {
    NAME
    DATACENTER_NAME
    CREATED_AT
    UPDATED_AT
  }

  input ServerSort {
    field: ServerSortField!
    direction: SortDirection! = ASC
  }

  """
  A new server. name is 1 to 100 characters, unique within its datacenter ignoring case (else CONFLICT). notes is up to 10000
  characters, blank or null for none. The datacenter must exist, else NOT_FOUND. publicIpv4, publicIpv6, privateIpv4 and
  privateIpv6 each take up to 32 addresses of their family, none twice in one list, with no netmask or zone id (else
  BAD_USER_INPUT); floatingIps takes the same, of either family; left out or null for none.
  """
  input ServerInput {
    idDatacenter: ID!
    name: String!
    notes: String
    publicIpv4: [String!]
    publicIpv6: [String!]
    privateIpv4: [String!]
    privateIpv6: [String!]
    floatingIps: [String!]
  }

  """
  A patch: a field left out is unchanged; notes takes null (or a blank text), which clears it. An address list that is given
  replaces the whole list, by the rules of ServerInput; null or [] empties it. A server does not move to another datacenter.
  """
  input ServerUpdateInput {
    name: String
    notes: String
    publicIpv4: [String!]
    publicIpv6: [String!]
    privateIpv4: [String!]
    privateIpv6: [String!]
    floatingIps: [String!]
  }

  extend type Query {
    """
    A page of the servers of one datacenter (idDatacenter) or of all of them, which is the picker of a service. search matches the
    server's name and its datacenter's name anywhere in them, ignoring case (% and _ match themselves); sort defaults to
    DATACENTER_NAME ASC, NAME ASC (see SortDirection); limit is 1 to 100; ties are broken by id, so pages are stable. An
    idDatacenter that names no datacenter answers an empty page. Errors: BAD_USER_INPUT.
    """
    servers(idDatacenter: ID, search: String, sort: [ServerSort!], limit: Int = 25, offset: Int = 0): ServerPage!

    """
    One server. Errors: NOT_FOUND.
    """
    server(id: ID!): Server!
  }

  extend type Mutation {
    """
    Errors: NOT_FOUND (no such datacenter), BAD_USER_INPUT (a field is refused), CONFLICT (the name is taken in the datacenter).
    """
    createServer(input: ServerInput!): Server!

    """
    Errors: NOT_FOUND, BAD_USER_INPUT, CONFLICT (the name is taken in the datacenter).
    """
    updateServer(id: ID!, input: ServerUpdateInput!): Server!

    """
    Its SSH endpoint, users and keys go with it, secrets included. Answers true. Errors: NOT_FOUND, CONFLICT (a service still
    runs on it, or the SSH route to another server jumps through one of its users).
    """
    deleteServer(id: ID!): Boolean!
  }
`
