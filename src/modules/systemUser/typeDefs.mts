export const typeDefs = /* GraphQL */ `
  """
  An account of a server's operating system. A server's system users are a list of their own, apart from its SSH users.
  """
  type SystemUser {
    id: ID!
    idServer: ID!
    username: String!

    """
    The shell the account runs (/bin/bash), or null.
    """
    shell: String
    notes: String
    hasPassword: Boolean!

    """
    What revealSecret takes, or null with no password. No operation answers the password itself.
    """
    passwordSecretId: ID

    """
    ISO 8601, UTC.
    """
    createdAt: String!

    """
    ISO 8601, UTC.
    """
    updatedAt: String!
  }

  extend type Server {
    """
    Its system users, by username ignoring case.
    """
    systemUsers: [SystemUser!]!
  }

  """
  A new system user. username is 1 to 128 letters, digits and _ . @ \\ $ -, starting with a letter, a digit or _. shell, one line
  of at most 255 characters, password and notes are optional.
  """
  input SystemUserInput {
    idServer: ID!
    username: String!
    shell: String
    password: String
    notes: String
  }

  """
  A patch: a field left out is unchanged; username takes no null, and null removes the shell, password or notes.
  """
  input SystemUserUpdateInput {
    username: String
    shell: String
    password: String
    notes: String
  }

  extend type Mutation {
    """
    Errors: NOT_FOUND (no such server), BAD_USER_INPUT, CONFLICT (the username is taken on the server).
    """
    createSystemUser(input: SystemUserInput!): SystemUser!

    """
    Errors: NOT_FOUND, BAD_USER_INPUT, CONFLICT (the username is taken on the server).
    """
    updateSystemUser(id: ID!, input: SystemUserUpdateInput!): SystemUser!

    """
    Its password goes with it. Answers true. Errors: NOT_FOUND.
    """
    deleteSystemUser(id: ID!): Boolean!
  }
`
