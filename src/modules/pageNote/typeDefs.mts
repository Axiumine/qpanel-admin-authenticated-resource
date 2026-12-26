export const typeDefs = /* GraphQL */ `
  """
  The note the admin keeps on one page of the panel.
  """
  type PageNote {
    """
    The page's path, as the address bar shows it without the query: /clients/<id>.
    """
    page: String!
    body: String!

    """
    ISO 8601, UTC.
    """
    updatedAt: String!
  }

  extend type Query {
    """
    The note of a page, or null when it has none. page starts with / and is at most 512 characters. Errors: BAD_USER_INPUT.
    """
    pageNote(page: String!): PageNote
  }

  extend type Mutation {
    """
    Writes the note of a page, in place of the one it had. body is trimmed, at most 10000 characters: a blank body deletes the
    note and answers null. page as in pageNote. Errors: BAD_USER_INPUT.
    """
    savePageNote(page: String!, body: String!): PageNote
  }
`
