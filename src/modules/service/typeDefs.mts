export const typeDefs = /* GraphQL */ `
  """
  A service a subdomain runs: a name, an optional port and, when it is invoiced on its own, a price.
  """
  type Service {
    id: ID!
    idSubdomain: ID!
    name: String!

    """
    1 to 65535, or null when the service has no port of its own.
    """
    port: Int

    """
    The amount of each invoice, in euro cents (EUR is the only currency), or null when the service is not invoiced on its own.
    priceCents, invoiceFrequency and paymentTermsDays are all null or all set.
    """
    priceCents: Int
    invoiceFrequency: InvoiceFrequency

    """
    Days the client has to pay an invoice, 0 to 365, or null with the price.
    """
    paymentTermsDays: Int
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
  A new service. name is 1 to 100 characters, unique within its subdomain (else CONFLICT). port is 1 to 65535. The three billing
  fields come together or not at all: all null (or left out), or priceCents, invoiceFrequency and paymentTermsDays all set. The
  subdomain must exist, else NOT_FOUND.
  """
  input ServiceInput {
    idSubdomain: ID!
    name: String!
    port: Int
    priceCents: Int
    invoiceFrequency: InvoiceFrequency
    paymentTermsDays: Int
    notes: String
  }

  """
  A patch: a field left out is unchanged; port and notes take null, which clears them. The billing fields are written as a group:
  when the input names any of the three, an absent one counts as null, and the three must be all null (the service is no longer
  invoiced on its own) or all set. A service does not move to another subdomain.
  """
  input ServiceUpdateInput {
    name: String
    port: Int
    priceCents: Int
    invoiceFrequency: InvoiceFrequency
    paymentTermsDays: Int
    notes: String
  }

  extend type Subdomain {
    """
    The services it runs, by name. Read through a domain's tree they cost one statement for all its subdomains.
    """
    services: [Service!]!
  }

  extend type Mutation {
    createService(input: ServiceInput!): Service!
    updateService(id: ID!, input: ServiceUpdateInput!): Service!
    deleteService(id: ID!): Boolean!
  }
`
