export const typeDefs = /* GraphQL */ `
  """
  A login a service needs besides the address it listens on: a control panel, an SFTP or FTP account, an API key. No operation
  answers the secret: secretId is what revealSecret takes.
  """
  type ServiceCredential {
    id: ID!
    idService: ID!
    kind: ServiceCredentialKind!

    """
    1 to 100 characters, unique among the service's credentials.
    """
    label: String!

    """
    An http, https, ftp, ftps or sftp address with no user name and no password in it, or null.
    """
    url: String
    username: String
    secretId: ID!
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
  A new credential. label is 1 to 100 characters; url up to 2048, http, https, ftp, ftps or sftp, holding no user name or password
  (those have their own fields); username up to 128; secret is written, never read, and stored encrypted (1 byte to 64 KB, kept
  exactly as typed); notes up to 10000.
  """
  input ServiceCredentialInput {
    kind: ServiceCredentialKind!
    label: String!
    url: String
    username: String
    secret: String!
    notes: String
  }

  """
  A patch: a field left out is unchanged. url, username and notes take null, which clears them; kind, label and secret take none.
  """
  input ServiceCredentialUpdateInput {
    kind: ServiceCredentialKind
    label: String
    url: String
    username: String
    secret: String
    notes: String
  }

  extend type Service {
    """
    Its credentials, by label, ignoring case.
    """
    credentials: [ServiceCredential!]!
  }

  extend type Mutation {
    """
    Errors: NOT_FOUND (no such service), BAD_USER_INPUT, CONFLICT (the label is taken for the service).
    """
    createServiceCredential(idService: ID!, input: ServiceCredentialInput!): ServiceCredential!

    """
    Errors: NOT_FOUND, BAD_USER_INPUT, CONFLICT (the label is taken for the service).
    """
    updateServiceCredential(id: ID!, input: ServiceCredentialUpdateInput!): ServiceCredential!

    """
    Its secret goes with it. Answers true. Errors: NOT_FOUND.
    """
    deleteServiceCredential(id: ID!): Boolean!
  }
`
