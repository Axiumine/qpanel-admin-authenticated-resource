export const typeDefs = /* GraphQL */ `
  """
  An ISO image a server can be installed from. The list is kept in the settings.
  """
  type IsoImage {
    id: ID!

    """
    1 to 100 characters, unique ignoring case.
    """
    name: String!

    """
    The picture as a data URL (data:<mime>;base64,...) an <img> renders as it is, or null when it has none.
    """
    imageDataUrl: String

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
  One page of ISO images and how many match in all.
  """
  type IsoImagePage {
    items: [IsoImage!]!
    total: Int!
  }

  """
  What ISO images can be sorted by. Text is compared case-insensitively.
  """
  enum IsoImageSortField {
    NAME
    CREATED_AT
    UPDATED_AT
  }

  input IsoImageSort {
    field: IsoImageSortField!
    direction: SortDirection! = ASC
  }

  """
  name is 1 to 100 characters, unique ignoring case. image follows the rules of IconInput; absent or null: no picture.
  """
  input IsoImageInput {
    name: String!
    image: IconInput
  }

  """
  What updateIsoImage changes. A field that is absent stays as it is; image accepts null to remove the picture.
  """
  input IsoImageUpdateInput {
    name: String
    image: IconInput
  }

  extend type Query {
    """
    A page of ISO images. search matches the name anywhere in it, ignoring case (% and _ match themselves); sort defaults to
    NAME ASC (see SortDirection); limit is 1 to 100; ties are broken by id, so pages are stable. Errors: BAD_USER_INPUT.
    """
    isoImages(search: String, sort: [IsoImageSort!], limit: Int = 25, offset: Int = 0): IsoImagePage!

    """
    One ISO image. Errors: NOT_FOUND.
    """
    isoImage(id: ID!): IsoImage!
  }

  extend type Mutation {
    """
    Errors: BAD_USER_INPUT (a field or the picture is refused), CONFLICT (the name is taken).
    """
    createIsoImage(input: IsoImageInput!): IsoImage!

    """
    Errors: NOT_FOUND, BAD_USER_INPUT, CONFLICT (the name is taken).
    """
    updateIsoImage(id: ID!, input: IsoImageUpdateInput!): IsoImage!

    """
    Answers true. Errors: NOT_FOUND, CONFLICT (a server still names this image).
    """
    deleteIsoImage(id: ID!): Boolean!
  }
`
