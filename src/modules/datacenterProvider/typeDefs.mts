export const typeDefs = /* GraphQL */ `
  """
  A provider of datacenters, of the list kept in the settings: who a datacenter is rented from or run by. ⚠️ No operation answers
  its password: hasPassword says whether one is stored, and secretId is what revealSecret takes.
  """
  type DatacenterProvider {
    id: ID!
    name: String!

    """
    The provider's website, an absolute http or https address.
    """
    websiteUrl: String

    """
    The user name of the account at the provider.
    """
    username: String
    hasPassword: Boolean!

    """
    The provider's logo as a data URL (data:<mime>;base64,...) an <img> renders as it is, or null when it has none.
    """
    logoDataUrl: String

    """
    The colour of the provider's datacenters on the map, #rrggbb in lower case, or null for the map's own.
    """
    color: String

    """
    The id of the stored secret, or null when there is none: what revealSecret takes.
    """
    secretId: ID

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
  One page of datacenter providers and how many match in all.
  """
  type DatacenterProviderPage {
    items: [DatacenterProvider!]!
    total: Int!
  }

  """
  What datacenter providers can be sorted by. Text is compared case-insensitively, and a provider with no value for the field comes
  last.
  """
  enum DatacenterProviderSortField {
    NAME
    WEBSITE_URL
    USERNAME
    CREATED_AT
    UPDATED_AT
  }

  input DatacenterProviderSort {
    field: DatacenterProviderSortField!
    direction: SortDirection! = ASC
  }

  """
  A new datacenter provider. Only name is required: 1 to 100 characters, unique ignoring case. websiteUrl is an absolute http or
  https address up to 2048 characters, username up to 128 characters; blank or null for none. password is written, never read: left
  out or null, the provider has none; a string is stored encrypted (1 byte to 64 KB, kept exactly as typed, no trimming). logo is
  as a registrar's icon (IconInput); absent or null for none. color is #rrggbb in either case, blank or null for none.
  """
  input DatacenterProviderInput {
    name: String!
    websiteUrl: String
    username: String
    password: String
    logo: IconInput
    color: String
  }

  """
  What updateDatacenterProvider changes. A field that is absent stays as it is; websiteUrl, username and color accept null (or a
  blank text) to clear the value, and logo accepts null; name takes no null. password: absent leaves the stored password alone, null removes it, a string
  replaces it (or stores the first one).
  """
  input DatacenterProviderUpdateInput {
    name: String
    websiteUrl: String
    username: String
    password: String
    logo: IconInput
    color: String
  }

  extend type Query {
    """
    A page of datacenter providers. search matches the name, the website and the user name anywhere in them, ignoring case (% and _
    match themselves); sort defaults to NAME ASC (see SortDirection); limit is 1 to 100; ties are broken by id, so pages are stable.
    Errors: BAD_USER_INPUT.
    """
    datacenterProviders(
      search: String
      sort: [DatacenterProviderSort!]
      limit: Int = 25
      offset: Int = 0
    ): DatacenterProviderPage!

    """
    One datacenter provider. Errors: NOT_FOUND.
    """
    datacenterProvider(id: ID!): DatacenterProvider!
  }

  extend type Mutation {
    """
    Errors: BAD_USER_INPUT (a field is refused, an empty password), CONFLICT (the name is taken).
    """
    createDatacenterProvider(input: DatacenterProviderInput!): DatacenterProvider!

    """
    Errors: NOT_FOUND, BAD_USER_INPUT, CONFLICT (the name is taken).
    """
    updateDatacenterProvider(id: ID!, input: DatacenterProviderUpdateInput!): DatacenterProvider!

    """
    Deletes the provider and its stored password. Answers true. Errors: NOT_FOUND, CONFLICT (a datacenter still names it).
    """
    deleteDatacenterProvider(id: ID!): Boolean!
  }
`
