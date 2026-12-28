export const typeDefs = /* GraphQL */ `
  """
  A service a subdomain runs: a name, an optional port, the server and address it listens on and, when it is invoiced on its own,
  a price.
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
    The id of the server it runs on, or null.
    """
    idServer: ID

    """
    The server it runs on, or null. Read through a domain's tree the servers cost one statement for all its services.
    """
    server: Server

    """
    The address it listens on there: localhost, an IPv4 or an IPv6 address in canonical form (lower case, zeros compressed), or
    null. A service has a host only with a server.
    """
    host: String

    """
    Where the service is reached with a browser: an http or https URL with no user name or password, or null.
    """
    url: String

    """
    The version that runs, 1 to 100 characters, as the admin wrote it, or null.
    """
    version: String

    """
    Where its source code is: an http or https URL with no user name or password, an ssh URL with no password, or git@host:path,
    or null.
    """
    repositoryUrl: String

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
  A new service. name is 1 to 100 characters, unique within its subdomain (else CONFLICT). port is 1 to 65535. idServer names the
  server it runs on (else BAD_USER_INPUT). host is localhost, an IPv4 address or an IPv6 address (no brackets, zone or netmask),
  blank or null for none, and only with a server (else BAD_USER_INPUT). A server, host and port that are all set are unique among
  all services, localhost counting as 127.0.0.1 (else CONFLICT). The three billing fields come together or not at all: all null
  (or left out), or priceCents, invoiceFrequency and paymentTermsDays all set. A service of a LAN website takes none
  (BAD_USER_INPUT). The subdomain must exist, else NOT_FOUND.

  url is an http or https URL with no user name or password, at most 2048 characters. version is 1 to 100 characters, none a
  control character. repositoryUrl is an http or https URL with no user name or password (a user name there is as often a
  token), an ssh URL with no password, or git@host:path, at most 2048 characters. Each of the three is trimmed and takes blank
  or null for none; any other value is BAD_USER_INPUT.
  """
  input ServiceInput {
    idSubdomain: ID!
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
  A patch: a field left out is unchanged; port, idServer, host, url, version, repositoryUrl and notes take null, which clears
  them. The rules of ServiceInput hold for the service as the patch leaves it: removing the server of a service with a host takes
  host: null too. The billing fields are written as a group: when the input names any of the three, an absent one counts as null,
  and the three must be all null (the service is no longer invoiced on its own) or all set. A service does not move to another
  subdomain.
  """
  input ServiceUpdateInput {
    name: String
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
