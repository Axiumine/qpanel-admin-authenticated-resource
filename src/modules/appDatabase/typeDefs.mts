export const typeDefs = /* GraphQL */ `
  """
  A database an application uses on an instance: a PostgreSQL, MySQL, MongoDB or Neo4j database, a Qdrant collection, or a Redis
  database index (0 to 15, as text; a Redis Cluster has 0 alone).
  """
  type AppDatabase {
    id: ID!
    idDbInstance: ID!
    name: String!

    """
    The users of the database, by username (ignoring case).
    """
    users: [AppDatabaseUser!]!

    """
    The instance, with its nodes in order: what a connection string needs.
    """
    instance: DbInstance!

    """
    The subdomains that use any of its users, each once, by domain and label.
    """
    subdomains: [Subdomain!]!
    createdAt: String!
    updatedAt: String!
  }

  """
  A user an application connects as, on one database. ⚠️ No operation answers its password: hasPassword says whether one is stored, and
  secretId is what revealSecret takes. The names of the database and the instance are joined in, so a list needs no second query.
  """
  type AppDatabaseUser {
    id: ID!
    idAppDatabase: ID!
    databaseName: String!
    idDbInstance: ID!
    instanceName: String!
    engine: DbEngine!
    username: String!

    """
    MongoDB's authSource: the database the user authenticates against. Null when none is stored, and for the other engines.
    """
    authDatabase: String

    """
    MySQL's host part ('%' by default). Null for the other engines.
    """
    hostPattern: String

    """
    As written: engine-specific grants (MongoDB roles or role@db, PostgreSQL attributes and memberships, MySQL privileges, a Redis ACL rule, Neo4j roles,
    a Qdrant key's access).
    """
    roles: [String!]!
    hasPassword: Boolean!

    """
    The id of the stored secret, or null when there is none: what revealSecret takes.
    """
    secretId: ID

    """
    The entries of roles that the engine's catalogue knows, in order.
    """
    knownRoles: [String!]!

    """
    The free entries of roles (the catalogue does not know them). They are allowed: the SPA warns about each.
    """
    unknownRoles: [String!]!
    notes: String
    createdAt: String!
    updatedAt: String!

    """
    Its database, which answers its instance with the nodes in order: the whole input of a connection string.
    """
    appDatabase: AppDatabase!

    """
    The subdomains that use this user, by domain and label, each with its fqdn.
    """
    subdomains: [Subdomain!]!
  }

  extend type DbInstance {
    """
    The application databases of the instance by name, each with its users and subdomains (three statements, however many).
    """
    appDatabases: [AppDatabase!]!
  }

  extend type Subdomain {
    """
    The application database users this subdomain uses, with their database and instance names (one statement).
    """
    databaseUsers: [AppDatabaseUser!]!
  }

  """
  A new application database. name is checked against the instance's engine: PostgreSQL up to 63 bytes, MySQL up to 64 characters, MongoDB
  up to 63 bytes with none of / \\ . " $ * < > : | ? and no space, Neo4j 3 to 63 characters (an ASCII letter, then ASCII letters,
  digits, . and -) not starting with system, stored in lower case, Qdrant (a collection) up to 255 characters with none of
  < > : " / \\ | ? * and no control character, Redis a database index 0 to 15 written as text, and 0 alone on an instance with the
  CLUSTER topology (a Redis Cluster has database 0 only). Unique on the instance.
  """
  input AppDatabaseInput {
    idDbInstance: ID!
    name: String!
  }

  """
  What updateAppDatabase changes: the name (renamed, checked as above). A database stays on its instance.
  """
  input AppDatabaseUpdateInput {
    name: String
  }

  """
  A new application database user: the same fields as a management account. username is 1 to 128 characters and unique on the
  database. On a QDRANT collection a user is one API key: username its name, password the key. authDatabase (up to 64 characters) is for MONGODB instances and must be null for the others. hostPattern (up to 255
  characters of letters, digits and . - _ : / %) is for MYSQL instances, where it defaults to '%', and must be null for the others.
  roles is up to 100 entries of 1 to 500 characters each, free entries allowed; left out it is empty. password is written, never read:
  left out or null, the user has none; a string is stored encrypted (1 byte to 64 KB, kept exactly as typed, no trimming).
  """
  input AppDatabaseUserInput {
    idAppDatabase: ID!
    username: String!
    authDatabase: String
    hostPattern: String
    roles: [String!]
    password: String
    notes: String
  }

  """
  What updateAppDatabaseUser changes. A user stays in its database. A field that is absent stays as it is; authDatabase, hostPattern (a
  MySQL user takes '%') and notes accept null (or a blank text) to clear the value; username and roles take no null. password: absent
  leaves the stored password alone, null removes it, a string replaces it (or stores the first one).
  """
  input AppDatabaseUserUpdateInput {
    username: String
    authDatabase: String
    hostPattern: String
    roles: [String!]
    password: String
    notes: String
  }

  extend type Query {
    """
    One application database user with everything a connection panel needs. Errors: NOT_FOUND.
    """
    appDatabaseUser(id: ID!): AppDatabaseUser!
  }

  extend type Mutation {
    """
    Errors: NOT_FOUND (no such instance), BAD_USER_INPUT (a name the engine does not accept), CONFLICT (the name is taken on the instance).
    """
    createAppDatabase(input: AppDatabaseInput!): AppDatabase!

    """
    Errors: NOT_FOUND, BAD_USER_INPUT, CONFLICT.
    """
    updateAppDatabase(id: ID!, input: AppDatabaseUpdateInput!): AppDatabase!

    """
    Deletes the database with its users, their stored passwords and their links. Answers true. Errors: NOT_FOUND.
    """
    deleteAppDatabase(id: ID!): Boolean!

    """
    Errors: NOT_FOUND (no such database), BAD_USER_INPUT (a field is refused, an empty password, a hostPattern the engine does not have),
    CONFLICT (the username is taken on the database).
    """
    createAppDatabaseUser(input: AppDatabaseUserInput!): AppDatabaseUser!

    """
    Errors: NOT_FOUND, BAD_USER_INPUT, CONFLICT.
    """
    updateAppDatabaseUser(id: ID!, input: AppDatabaseUserUpdateInput!): AppDatabaseUser!

    """
    Deletes the user and its stored password. Answers true. Errors: NOT_FOUND.
    """
    deleteAppDatabaseUser(id: ID!): Boolean!

    """
    The subdomain uses the user. Idempotent: linking twice answers true as well. Errors: NOT_FOUND (no such subdomain or user).
    """
    linkSubdomainDatabaseUser(idSubdomain: ID!, idAppDatabaseUser: ID!): Boolean!

    """
    Answers true when it removed a link and false when there was none. Errors: NOT_FOUND (a malformed id).
    """
    unlinkSubdomainDatabaseUser(idSubdomain: ID!, idAppDatabaseUser: ID!): Boolean!
  }
`
