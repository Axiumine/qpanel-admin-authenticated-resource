export const typeDefs = /* GraphQL */ `
  """
  One of the agency's clients. Only legalName is required: a client is created with what is known and completed later. Every
  text is trimmed, and a blank one is null.
  """
  type Client {
    id: ID!
    legalName: String!

    """
    The name the client trades under, when it differs from the legal name. Up to 200 characters.
    """
    tradingName: String

    """
    Partita IVA (the VAT number), as the client gives it. Free text, up to 32 characters: a foreign client has none, so no checksum is asked.
    """
    vatNumber: String

    """
    Codice fiscale (the tax code). Free text, up to 32 characters.
    """
    taxCode: String

    """
    Up to 200 characters.
    """
    addressLine: String

    """
    Up to 20 characters.
    """
    postalCode: String

    """
    Up to 100 characters.
    """
    city: String

    """
    Up to 100 characters (an Italian client writes the two-letter code).
    """
    province: String

    """
    ISO 3166-1 alpha-2, two letters. Stored in upper case.
    """
    countryCode: String

    """
    An email address, stored in lower case.
    """
    email: String

    """
    Up to 40 characters.
    """
    phone: String

    """
    The certified email address (PEC, Italian). Same shape as email.
    """
    pec: String

    """
    The e-invoicing recipient code (codice SDI, Italian). Free text, up to 16 characters.
    """
    sdiCode: String

    """
    Where invoices go. Same shape as email.
    """
    billingEmail: String

    """
    The billing address, when it differs from the address. Up to 200 characters.
    """
    billingAddressLine: String

    """
    Up to 20 characters.
    """
    billingPostalCode: String

    """
    Up to 100 characters.
    """
    billingCity: String

    """
    Up to 100 characters.
    """
    billingProvince: String

    """
    ISO 3166-1 alpha-2, two letters. Stored in upper case.
    """
    billingCountryCode: String

    """
    Spaces are ignored and the value is stored in upper case, once its ISO 7064 mod-97 check passes.
    """
    iban: String

    """
    The person to talk to. Up to 200 characters.
    """
    contactName: String

    """
    Up to 40 characters.
    """
    contactPhone: String

    """
    Same shape as email.
    """
    contactEmail: String

    """
    When the client was archived, ISO 8601 UTC, or null for an active client. An archived client keeps its domains and is left
    out of clients unless includeArchived is true.
    """
    archivedAt: String

    """
    The client's notes, newest first.
    """
    notes: [ClientNote!]!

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
  A free-text note on a client.
  """
  type ClientNote {
    id: ID!
    idClient: ID!
    body: String!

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
  One page of clients and how many match in all.
  """
  type ClientPage {
    items: [Client!]!
    total: Int!
  }

  """
  What clients can be sorted by. Text is compared case-insensitively, and a client with no value comes last in either direction.
  STATUS ascending is the active clients before the archived ones.
  """
  enum ClientSortField {
    LEGAL_NAME
    TRADING_NAME
    CITY
    EMAIL
    STATUS
    CREATED_AT
    UPDATED_AT
  }

  input ClientSort {
    field: ClientSortField!
    direction: SortDirection! = ASC
  }

  """
  What createClient takes: the fields of Client a caller may set. Every field but legalName is optional, and null or blank leaves
  it empty.
  """
  input ClientInput {
    """
    1 to 200 characters.
    """
    legalName: String!

    """
    The name the client trades under, when it differs from the legal name. Up to 200 characters.
    """
    tradingName: String

    """
    Partita IVA (the VAT number), as the client gives it. Free text, up to 32 characters: a foreign client has none, so no checksum is asked.
    """
    vatNumber: String

    """
    Codice fiscale (the tax code). Free text, up to 32 characters.
    """
    taxCode: String

    """
    Up to 200 characters.
    """
    addressLine: String

    """
    Up to 20 characters.
    """
    postalCode: String

    """
    Up to 100 characters.
    """
    city: String

    """
    Up to 100 characters (an Italian client writes the two-letter code).
    """
    province: String

    """
    ISO 3166-1 alpha-2, two letters. Stored in upper case.
    """
    countryCode: String

    """
    An email address, stored in lower case.
    """
    email: String

    """
    Up to 40 characters.
    """
    phone: String

    """
    The certified email address (PEC, Italian). Same shape as email.
    """
    pec: String

    """
    The e-invoicing recipient code (codice SDI, Italian). Free text, up to 16 characters.
    """
    sdiCode: String

    """
    Where invoices go. Same shape as email.
    """
    billingEmail: String

    """
    The billing address, when it differs from the address. Up to 200 characters.
    """
    billingAddressLine: String

    """
    Up to 20 characters.
    """
    billingPostalCode: String

    """
    Up to 100 characters.
    """
    billingCity: String

    """
    Up to 100 characters.
    """
    billingProvince: String

    """
    ISO 3166-1 alpha-2, two letters. Stored in upper case.
    """
    billingCountryCode: String

    """
    Spaces are ignored and the value is stored in upper case, once its ISO 7064 mod-97 check passes.
    """
    iban: String

    """
    The person to talk to. Up to 200 characters.
    """
    contactName: String

    """
    Up to 40 characters.
    """
    contactPhone: String

    """
    Same shape as email.
    """
    contactEmail: String
  }

  """
  What updateClient changes. A field that is absent stays as it is; null or blank clears an optional one; legalName cannot be
  cleared. The caps and shapes are those of ClientInput.
  """
  input ClientUpdateInput {
    legalName: String

    tradingName: String

    vatNumber: String

    taxCode: String

    addressLine: String

    postalCode: String

    city: String

    province: String

    countryCode: String

    email: String

    phone: String

    pec: String

    sdiCode: String

    billingEmail: String

    billingAddressLine: String

    billingPostalCode: String

    billingCity: String

    billingProvince: String

    billingCountryCode: String

    iban: String

    contactName: String

    contactPhone: String

    contactEmail: String
  }

  """
  The column filters of clients. Each field given narrows the list, and all of them apply with the search and includeArchived
  (archived: true with includeArchived false keeps nothing). A text matches anywhere in the value, ignoring case (% and _ match
  themselves), and a blank one is as absent as null.
  """
  input ClientFilter {
    legalName: String
    tradingName: String
    city: String
    email: String
    archived: Boolean
    createdAt: DayRange
  }

  extend type Query {
    """
    A page of clients. search matches legalName, tradingName, vatNumber, taxCode, city, email, pec, contactName and contactEmail
    anywhere in them, ignoring case (% and _ match themselves); sort defaults to LEGAL_NAME ASC; limit is 1 to 100; ties are
    broken by id, so pages are stable; archived clients are left out unless includeArchived. Errors: BAD_USER_INPUT.
    """
    clients(
      search: String
      filter: ClientFilter
      sort: [ClientSort!]
      limit: Int = 25
      offset: Int = 0
      includeArchived: Boolean = false
    ): ClientPage!

    """
    One client, archived or not, with its notes. Errors: NOT_FOUND.
    """
    client(id: ID!): Client!
  }

  extend type Mutation {
    """
    Errors: BAD_USER_INPUT (a field is refused).
    """
    createClient(input: ClientInput!): Client!

    """
    Errors: NOT_FOUND, BAD_USER_INPUT.
    """
    updateClient(id: ID!, input: ClientUpdateInput!): Client!

    """
    Sets archivedAt (an archived client keeps the date it was archived). Errors: NOT_FOUND.
    """
    archiveClient(id: ID!): Client!

    """
    Clears archivedAt. Errors: NOT_FOUND.
    """
    unarchiveClient(id: ID!): Client!

    """
    Deletes the client and its notes. Answers true. Errors: NOT_FOUND, CONFLICT (the client still holds domains: archive it instead).
    """
    deleteClient(id: ID!): Boolean!

    """
    body is trimmed, 1 to 10000 characters. Errors: NOT_FOUND (no such client), BAD_USER_INPUT.
    """
    addClientNote(idClient: ID!, body: String!): ClientNote!

    """
    Errors: NOT_FOUND, BAD_USER_INPUT.
    """
    updateClientNote(id: ID!, body: String!): ClientNote!

    """
    Answers true. Errors: NOT_FOUND.
    """
    deleteClientNote(id: ID!): Boolean!
  }
`
