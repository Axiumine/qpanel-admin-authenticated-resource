export const typeDefs = /* GraphQL */ `
  """
  A name under a domain: staging.example.com, api.staging.example.com. It may carry the environment it serves.
  """
  type Subdomain {
    id: ID!
    idDomain: ID!

    """
    One or more DNS labels joined by dots (\`staging\`, \`api.staging\`), in the A-label form, lower case.
    """
    label: String!

    """
    The label and the domain's name (\`staging.xn--mller-kva.de\`), A-labels. What is stored and what DNS knows.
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
  A new subdomain. label is one or more labels joined by dots (staging, api.staging); an IDN label is accepted and stored as its
  A-label. The FQDN it makes with the domain's name is at most 253 characters. The domain must exist, else NOT_FOUND. A label
  already used under the domain is a CONFLICT.
  """
  input SubdomainInput {
    idDomain: ID!
    label: String!
    environment: Environment
    notes: String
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
    The domain's subdomains by label, each with its services: the whole tree in two statements.
    """
    subdomains: [Subdomain!]!
  }

  extend type Mutation {
    createSubdomain(input: SubdomainInput!): Subdomain!
    updateSubdomain(id: ID!, input: SubdomainUpdateInput!): Subdomain!

    """
    Deletes the subdomain and, with it, its services and its links to database users.
    """
    deleteSubdomain(id: ID!): Boolean!
  }
`
