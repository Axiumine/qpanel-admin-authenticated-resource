export const typeDefs = /* GraphQL */ `
  """
  A domain name the agency manages for a client: who holds it, where it is registered, when it expires and what it costs.
  """
  type Domain {
    id: ID!

    """
    The name in its A-label form, lower case (\`xn--mller-kva.de\`). This is what is stored and what a search matches.
    """
    name: String!

    """
    The name as a person reads it (\`müller.de\`). The same as name for a name with no IDN label.
    """
    unicodeName: String!
    idRegistrar: ID!

    """
    The registrar's name, so a list needs no second query.
    """
    registrarName: String!

    """
    The client that holds the domain.
    """
    idClient: ID!

    """
    The holder's legal name.
    """
    clientName: String!

    """
    The day the registration expires, YYYY-MM-DD (a calendar date, with no time zone).
    """
    expiresOn: String!

    """
    Whole days from today (UTC) to expiresOn: 0 on the day, negative once it has expired.
    """
    daysToExpiry: Int!

    """
    The amount of each invoice, in euro cents (EUR is the only currency): 1500 is EUR 15.
    """
    priceCents: Int!
    invoiceFrequency: InvoiceFrequency!

    """
    Days the client has to pay an invoice, 0 to 365.
    """
    paymentTermsDays: Int!
    autoRenew: Boolean!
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
  One page of domains and how many match in all.
  """
  type DomainPage {
    items: [Domain!]!
    total: Int!
  }

  """
  What domains can be sorted by. Text is compared case-insensitively. REGISTRAR_NAME and CLIENT_NAME are the row's registrarName
  and clientName.
  """
  enum DomainSortField {
    NAME
    REGISTRAR_NAME
    CLIENT_NAME
    EXPIRES_ON
    PRICE_CENTS
    CREATED_AT
    UPDATED_AT
  }

  input DomainSort {
    field: DomainSortField!
    direction: SortDirection! = ASC
  }

  """
  A new domain. name is a U-label or an A-label (müller.de or xn--mller-kva.de), at least two labels, at most 253 characters in
  the A-label form, one final dot allowed. expiresOn is a real calendar date, YYYY-MM-DD. priceCents is at least 0. The client
  must exist and must not be archived. A field left out takes the column's default: ANNUAL, 30 days, no auto-renew, no notes.
  None of the fields that have a default takes null.
  """
  input DomainInput {
    name: String!
    idRegistrar: ID!
    idClient: ID!
    expiresOn: String!
    priceCents: Int!
    invoiceFrequency: InvoiceFrequency
    paymentTermsDays: Int
    autoRenew: Boolean
    notes: String
  }

  """
  A patch: a field left out is unchanged, and only notes takes null (which clears it). A move to another client is refused when
  that client is archived.
  """
  input DomainUpdateInput {
    name: String
    idRegistrar: ID
    idClient: ID
    expiresOn: String
    priceCents: Int
    invoiceFrequency: InvoiceFrequency
    paymentTermsDays: Int
    autoRenew: Boolean
    notes: String
  }

  """
  The column filters of domains. Each field given narrows the list, and all of them apply with the search and the other arguments.
  A text matches anywhere in the value, ignoring case (% and _ match themselves), and a blank one is as absent as null; name is read
  as search is. daysToExpiry counts whole days from today (UTC), negative for a domain that has expired; priceCents is in cents.
  """
  input DomainFilter {
    name: String
    registrarName: String
    clientName: String
    expiresOn: DayRange
    daysToExpiry: IntRange
    priceCents: IntRange
  }

  extend type Client {
    """
    The domains the client holds, by name.
    """
    domains: [Domain!]!
  }

  extend type Query {
    """
    A page of domains. search matches the A-label name (a text with non-ASCII characters is converted first). idClient and
    idRegistrar narrow the list. expiringWithinDays (0 to 3650) keeps the domains that expire on or before today plus that many
    days, the ones that have already expired included, and orders them soonest first when no sort is named. Without it the
    default sort is NAME ASC.
    """
    domains(
      search: String
      filter: DomainFilter
      sort: [DomainSort!]
      limit: Int = 25
      offset: Int = 0
      idClient: ID
      idRegistrar: ID
      expiringWithinDays: Int
    ): DomainPage!

    """
    One domain, or NOT_FOUND.
    """
    domain(id: ID!): Domain!
  }

  extend type Mutation {
    createDomain(input: DomainInput!): Domain!
    updateDomain(id: ID!, input: DomainUpdateInput!): Domain!

    """
    Deletes the domain and, with it, its subdomains and their services.
    """
    deleteDomain(id: ID!): Boolean!
  }
`
