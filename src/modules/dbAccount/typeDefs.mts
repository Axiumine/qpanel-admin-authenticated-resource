export const typeDefs = /* GraphQL */ `
  """
  A management account of a database instance (root, postgres, userAdminAnyDatabase...): the credentials the agency itself uses to
  administer it. Qdrant has no users: an account of a QDRANT instance is one API key, username its name and password the key. ⚠️ No operation answers its password: hasPassword says whether one is stored, and secretId is what revealSecret takes.
  """
  type DbAccount {
    id: ID!
    idDbInstance: ID!
    username: String!

    """
    MongoDB's authSource. Null for the other engines.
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

    """
    The account's instance, with its nodes in order: the input of a connection string (read only when the query asks for it).
    """
    instance: DbInstance!

    """
    ISO 8601, UTC.
    """
    createdAt: String!

    """
    ISO 8601, UTC.
    """
    updatedAt: String!
  }

  extend type DbInstance {
    """
    The instance's management accounts, by username (ignoring case).
    """
    accounts: [DbAccount!]!
  }

  """
  A new management account. username is 1 to 128 characters. authDatabase (up to 64 characters) is for MONGODB instances and must be
  null for the others. hostPattern (up to 255 characters of letters, digits and . - _ : / %) is for MYSQL instances, where it defaults
  to '%', and must be null for the others. roles is up to 100 entries of 1 to 500 characters each, free entries allowed; left out it is
  empty. password is written, never read: left out or null, the account has none; a string is stored encrypted (1 byte to 64 KB, kept
  exactly as typed, no trimming).
  """
  input DbAccountInput {
    idDbInstance: ID!
    username: String!
    authDatabase: String
    hostPattern: String
    roles: [String!]
    password: String
    notes: String
  }

  """
  What updateDbAccount changes. An account stays on its instance. A field that is absent stays as it is; authDatabase, hostPattern
  (a MySQL account takes '%') and notes accept null (or a blank text) to clear the value; username and roles take no null. password:
  absent leaves the stored password alone, null removes it, a string replaces it (or stores the first one).
  """
  input DbAccountUpdateInput {
    username: String
    authDatabase: String
    hostPattern: String
    roles: [String!]
    password: String
    notes: String
  }

  extend type Query {
    """
    One management account with its instance. Errors: NOT_FOUND.
    """
    dbAccount(id: ID!): DbAccount!
  }

  extend type Mutation {
    """
    Errors: NOT_FOUND (no such instance), BAD_USER_INPUT (a field is refused, an empty password, a field the instance's engine does
    not have).
    """
    createDbAccount(input: DbAccountInput!): DbAccount!

    """
    Errors: NOT_FOUND, BAD_USER_INPUT.
    """
    updateDbAccount(id: ID!, input: DbAccountUpdateInput!): DbAccount!

    """
    Deletes the account and its stored password. Answers true. Errors: NOT_FOUND.
    """
    deleteDbAccount(id: ID!): Boolean!
  }
`
