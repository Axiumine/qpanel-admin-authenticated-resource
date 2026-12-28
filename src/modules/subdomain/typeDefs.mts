export const typeDefs = /* GraphQL */ `
  """
  A name under a domain: staging.example.com, api.staging.example.com. It may carry the environment it serves.
  """
  type Subdomain {
    id: ID!
    idDomain: ID!

    """
    One or more DNS labels joined by dots (\`staging\`, \`api.staging\`), in the A-label form, lower case; or \`@\`, the domain itself.
    """
    label: String!

    """
    The label and the domain's name (\`staging.xn--mller-kva.de\`), A-labels; the domain's name alone for \`@\`. What is stored and
    what DNS knows.
    """
    fqdn: String!

    """
    The FQDN as a person reads it (\`staging.müller.de\`).
    """
    unicodeFqdn: String!

    """
    Where it runs, or null for a name that belongs to no environment.
    """
    environment: Environment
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
  A service made with its subdomain: ServiceInput without idSubdomain, with the same rules.
  """
  input SubdomainServiceInput {
    name: String!
    port: Int
    idServer: ID
    host: String
    url: String
    version: String
    repositoryUrl: String
    priceCents: Int
    invoiceFrequency: InvoiceFrequency
    paymentTermsDays: Int
    notes: String
  }

  """
  A database made with its first user, with the rules of AppDatabaseInput.
  """
  input SubdomainNewDatabaseInput {
    idDbInstance: ID!
    name: String!
  }

  """
  A new application database user the new subdomain uses. Exactly one of idAppDatabase (a database that exists) and newDatabase (one
  made for this user) is set. The other fields are those of AppDatabaseUserInput, with the same rules; password is written, never
  read.
  """
  input SubdomainNewDatabaseUserInput {
    idAppDatabase: ID
    newDatabase: SubdomainNewDatabaseInput
    username: String!
    authDatabase: String
    hostPattern: String
    roles: [String!]
    password: String
    notes: String
  }

  """
  A new subdomain. label is one or more labels joined by dots (staging, api.staging), or @ for the domain itself; an IDN label is
  accepted and stored as its A-label. The FQDN it makes with the domain's name is at most 253 characters. The domain must exist,
  else NOT_FOUND. A label already used under the domain is a CONFLICT. A service of a LAN website takes no price (BAD_USER_INPUT).

  It can be given everything at once, each list up to 50 entries (left out or null for none): services; idAppDatabaseUsers, existing
  application database users to link (a repeated id counts once); newDatabaseUsers, users to make and link, each with newDatabase
  making a database of its own.
  """
  input SubdomainInput {
    idDomain: ID!
    label: String!
    environment: Environment
    notes: String
    services: [SubdomainServiceInput!]
    idAppDatabaseUsers: [ID!]
    newDatabaseUsers: [SubdomainNewDatabaseUserInput!]
  }

  """
  A patch: a field left out is unchanged; environment and notes take null, which clears them. A subdomain does not move to another
  domain.
  """
  input SubdomainUpdateInput {
    label: String
    environment: Environment
    notes: String
  }

  extend type Domain {
    """
    The domain's subdomains by label, each with its services: one statement per level of the tree.
    """
    subdomains: [Subdomain!]!
  }

  extend type Mutation {
    """
    Makes the subdomain with everything the input gives it, all or nothing: a refusal leaves no subdomain, service, database, user,
    password or link. Errors: NOT_FOUND (no such domain), BAD_USER_INPUT (a field is refused, a list over 50, a user that names both
    or neither of idAppDatabase and newDatabase, a server, user, database or instance that names nothing, a database name or
    hostPattern the engine does not accept), CONFLICT (the label, a service name, a server with that host and port, a database name
    on the instance or a username on the database is taken).
    """
    createSubdomain(input: SubdomainInput!): Subdomain!
    updateSubdomain(id: ID!, input: SubdomainUpdateInput!): Subdomain!

    """
    Deletes the subdomain and, with it, its services and its links to database users.
    """
    deleteSubdomain(id: ID!): Boolean!
  }
`
