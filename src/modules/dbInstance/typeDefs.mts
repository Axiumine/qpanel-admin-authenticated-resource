export const typeDefs = /* GraphQL */ `
  """
  One thing a node listens on. host and port are what a connection uses: what was written for the node, else the default, which is
  its server's address (the first private IPv4, public IPv4, private IPv6, public IPv6 or floating one) and its engine's port
  (26379 for a Redis node whose role is sentinel). customHost and customPort are what was written, null for a default.
  """
  type DbInstanceNodeAddress {
    host: String!
    port: Int!
    customHost: String
    customPort: Int
  }

  """
  One server of a database instance: where it runs and how it is reached.
  """
  type DbInstanceNode {
    id: ID!
    idDatacenter: ID!

    """
    The datacenter's name, so a list needs no second query.
    """
    datacenterName: String!

    """
    The server the node runs on. Null only for a node written before a node named one.
    """
    idServer: ID
    serverName: String

    """
    What the node listens on, at least one, in the order they were written.
    """
    addresses: [DbInstanceNodeAddress!]!

    """
    The host of the first address: a host name or an IP literal, lower case, with no scheme, port or path.
    """
    host: String!

    """
    The port of the first address.
    """
    port: Int!

    """
    What the server does in the instance (primary, secondary, arbiter, master, replica, sentinel, a shard...). Free text.
    """
    nodeRole: String

    """
    The index in the instance's list, from 0: the order the connection builders read, the first node being the one a single-host output names.
    """
    position: Int!
  }

  """
  A database instance the agency runs: a MongoDB replica set, a Redis cluster, a PostgreSQL server. It has one or more nodes, and
  management accounts (DbInstance.accounts).
  """
  type DbInstance {
    id: ID!
    engine: DbEngine!

    """
    Unique.
    """
    name: String!
    version: String
    topology: DbTopology!

    """
    MongoDB replica sets (the set's name) and Redis Sentinel setups (the master's name) only.
    """
    replicaSetName: String

    """
    The environments the instance serves: at least one, none twice, in the order the enum declares them.
    """
    environments: [Environment!]!
    tls: Boolean!

    """
    The SRV record host of a mongodb+srv connection. MongoDB only.
    """
    srvHost: String

    """
    Connection options a connection string carries (a flat object of string, number or boolean values). Never a password or a key:
    those belong to the management accounts, which are encrypted.
    """
    params: JSONObject!
    notes: String

    """
    In the order the admin wrote them.
    """
    nodes: [DbInstanceNode!]!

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
  One page of database instances and how many match in all.
  """
  type DbInstancePage {
    items: [DbInstance!]!
    total: Int!
  }

  """
  What database instances can be sorted by. NAME is compared case-insensitively. ENGINE is alphabetical by the engine's name;
  TOPOLOGY follows the order DbTopology declares. DATACENTERS is the list of the instance's datacenter names, each once, in the order
  of its nodes, compared as one text in lower case. ENVIRONMENTS compares the lists element by element in the order Environment
  declares, a shorter list before a longer one that starts with it. NODE_COUNT is how many nodes the instance has.
  """
  enum DbInstanceSortField {
    NAME
    ENGINE
    TOPOLOGY
    DATACENTERS
    ENVIRONMENTS
    NODE_COUNT
    CREATED_AT
    UPDATED_AT
  }

  input DbInstanceSort {
    field: DbInstanceSortField!
    direction: SortDirection! = ASC
  }

  """
  A host and a port a node listens on. host is a host name (one or more labels) or an IP literal, up to 253 characters; left out,
  null or blank for the server's address. port is 1 to 65535; left out or null for the engine's port.
  """
  input DbInstanceNodeAddressInput {
    host: String
    port: Int
  }

  """
  One server of an instance. idServer must name a server (BAD_USER_INPUT otherwise); the node is in that server's datacenter.
  addresses has up to 32 entries, none twice; left out or empty for the defaults alone. A server with no address of its own needs
  a host in every entry, and at least one entry. nodeRole is up to 100 characters.
  """
  input DbInstanceNodeInput {
    idServer: ID!
    addresses: [DbInstanceNodeAddressInput!]
    nodeRole: String
  }

  """
  A new instance. The topology must be one the engine has (MONGODB: STANDALONE, REPLICA_SET, SHARDED; REDIS: STANDALONE,
  REPLICA_SET, CLUSTER, SENTINEL; POSTGRES and MYSQL: STANDALONE, REPLICA_SET, CLUSTER; NEO4J and QDRANT: STANDALONE, CLUSTER).
  replicaSetName goes with a MONGODB
  REPLICA_SET (the set's name) or a REDIS SENTINEL (the master's name) and with nothing else. srvHost goes with MONGODB and with
  no other engine. nodes has 1 to 50 entries, and exactly 1 when the topology is STANDALONE, whatever the engine. params is a flat object: keys a letter followed by up to 63 letters, digits or
  underscores, values strings, numbers or booleans, 4096 bytes of JSON at most. environments has at least one entry and names none
  twice; any order is taken and the enum's order is stored. A field left out takes the column's default: tls false, params {}. tls
  and params take no null.
  """
  input DbInstanceInput {
    engine: DbEngine!

    """
    1 to 100 characters, unique.
    """
    name: String!

    """
    Up to 50 characters.
    """
    version: String
    topology: DbTopology!

    """
    Up to 100 characters. MONGODB REPLICA_SET and REDIS SENTINEL only.
    """
    replicaSetName: String
    environments: [Environment!]!
    tls: Boolean

    """
    A host name or an IP literal. MONGODB only.
    """
    srvHost: String
    params: JSONObject

    """
    Up to 10000 characters.
    """
    notes: String
    nodes: [DbInstanceNodeInput!]!
  }

  """
  What updateDbInstance changes. The engine is not here: an instance keeps its engine. A field that is absent stays as it is;
  version, replicaSetName, srvHost and notes accept null to clear the value. environments, when present, replaces the whole list
  (at least one entry, none twice; null and an empty list are refused). nodes, when present, replaces the whole list (1 to 50
  entries). The topology, the replica set name and the SRV host are checked as they would be after the update: moving a MongoDB
  replica set or a Redis Sentinel setup to another topology needs replicaSetName: null in the same call, and an instance of
  another engine than MongoDB that has an SRV host stored needs srvHost: null. A STANDALONE instance has exactly one node, also
  checked as the instance would be after the update: the stored nodes count when nodes is absent, so a stored STANDALONE instance
  with several nodes refuses every update until a call gives it one node or another topology.
  """
  input DbInstanceUpdateInput {
    name: String
    version: String
    topology: DbTopology
    replicaSetName: String
    environments: [Environment!]
    tls: Boolean
    srvHost: String
    params: JSONObject
    notes: String
    nodes: [DbInstanceNodeInput!]
  }

  """
  The column filters of database instances. Each field given narrows the list, and all of them apply with the search and the other
  arguments. A text matches anywhere in the value, ignoring case (% and _ match themselves), and a blank one is as absent as null:
  datacenter matches the name of a datacenter of any node. environment keeps every instance that serves it; nodeCount is how many
  nodes the instance has.
  """
  input DbInstanceFilter {
    name: String
    engine: DbEngine
    topology: DbTopology
    datacenter: String
    environment: Environment
    nodeCount: IntRange
    createdAt: DayRange
  }

  extend type Query {
    """
    A page of database instances. search matches the name, the version, the replica set name, the SRV host and, of any node, a host
    written for it and its server's name and addresses, anywhere in them, ignoring case (% and _ match themselves). engine keeps exactly that engine; environment keeps every instance
    that serves that environment, alone or among others; idDatacenter keeps the instances that have a node in that datacenter; idDatacenterProvider keeps those that have a node in any datacenter
    of that provider. sort
    defaults to NAME ASC; limit is 1 to 100; ties are broken by id, so pages are stable. Errors: BAD_USER_INPUT.
    """
    dbInstances(
      search: String
      filter: DbInstanceFilter
      sort: [DbInstanceSort!]
      limit: Int = 25
      offset: Int = 0
      engine: DbEngine
      environment: Environment
      idDatacenter: ID
      idDatacenterProvider: ID
    ): DbInstancePage!

    """
    One database instance. Errors: NOT_FOUND.
    """
    dbInstance(id: ID!): DbInstance!
  }

  extend type Mutation {
    """
    Errors: BAD_USER_INPUT (a field, the engine and topology together, a node or a server that does not exist is refused),
    CONFLICT (the name is taken).
    """
    createDbInstance(input: DbInstanceInput!): DbInstance!

    """
    Errors: NOT_FOUND, BAD_USER_INPUT, CONFLICT (the name is taken).
    """
    updateDbInstance(id: ID!, input: DbInstanceUpdateInput!): DbInstance!

    """
    Deletes the instance, its nodes and its management accounts (with their passwords). Answers true. Errors: NOT_FOUND, CONFLICT
    (an application database still uses the instance).
    """
    deleteDbInstance(id: ID!): Boolean!
  }
`
