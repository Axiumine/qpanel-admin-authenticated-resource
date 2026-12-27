export const typeDefs = /* GraphQL */ `
  """
  A domain registrar: where the agency's domains are registered.
  """
  type Registrar {
    id: ID!
    name: String!

    """
    The registrar's website, an absolute http or https address.
    """
    websiteUrl: String

    """
    The registrar's icon as a data URL (data:<mime>;base64,...) an <img> renders as it is, or null when it has none.
    """
    iconDataUrl: String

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
  One page of registrars and how many match in all.
  """
  type RegistrarPage {
    items: [Registrar!]!
    total: Int!
  }

  """
  What registrars can be sorted by. Text is compared case-insensitively, and a registrar with no website comes last.
  """
  enum RegistrarSortField {
    NAME
    WEBSITE_URL
    CREATED_AT
    UPDATED_AT
  }

  input RegistrarSort {
    field: RegistrarSortField!
    direction: SortDirection! = ASC
  }

  """
  An icon, uploaded as JSON (this API takes no multipart upload). mime is image/png, image/jpeg, image/webp or image/svg+xml;
  base64 is the file's bytes in standard base64 with padding, at most 128 KB once decoded, and they must be the format mime
  declares. Draw an SVG through an <img> only: it can carry script.
  """
  input IconInput {
    mime: String!
    base64: String!
  }

  input RegistrarInput {
    """
    1 to 100 characters, unique.
    """
    name: String!

    """
    An absolute http or https address, up to 2048 characters. Blank or null for none.
    """
    websiteUrl: String

    """
    Absent or null: no icon.
    """
    icon: IconInput
  }

  """
  What updateRegistrar changes. A field that is absent stays as it is; websiteUrl and icon accept null to clear the value.
  """
  input RegistrarUpdateInput {
    name: String
    websiteUrl: String
    icon: IconInput
  }

  """
  The column filters of registrars. Each field given narrows the list, and all of them apply with the search. A text matches
  anywhere in the value, ignoring case (% and _ match themselves), and a blank one is as absent as null.
  """
  input RegistrarFilter {
    name: String
    websiteUrl: String
    createdAt: DayRange
  }

  extend type Query {
    """
    A page of registrars. search matches the name and the website anywhere in them, ignoring case (% and _ match themselves);
    sort defaults to NAME ASC (see SortDirection); limit is 1 to 100; ties are broken by id, so pages are stable. Errors:
    BAD_USER_INPUT.
    """
    registrars(search: String, filter: RegistrarFilter, sort: [RegistrarSort!], limit: Int = 25, offset: Int = 0): RegistrarPage!

    """
    One registrar. Errors: NOT_FOUND.
    """
    registrar(id: ID!): Registrar!
  }

  extend type Mutation {
    """
    Errors: BAD_USER_INPUT (a field or the icon is refused), CONFLICT (the name is taken).
    """
    createRegistrar(input: RegistrarInput!): Registrar!

    """
    Errors: NOT_FOUND, BAD_USER_INPUT, CONFLICT (the name is taken).
    """
    updateRegistrar(id: ID!, input: RegistrarUpdateInput!): Registrar!

    """
    Answers true. Errors: NOT_FOUND, CONFLICT (a domain still names this registrar).
    """
    deleteRegistrar(id: ID!): Boolean!
  }
`
