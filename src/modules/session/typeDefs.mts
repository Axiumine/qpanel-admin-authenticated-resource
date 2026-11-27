export const typeDefs = /* GraphQL */ `
  """
  The admin session behind the access token of this request.
  """
  type Session {
    """
    When the access token stops working, as an ISO 8601 UTC timestamp. The SPA schedules its refresh before it.
    """
    expiresAt: String!
  }

  extend type Query {
    """
    The current session. Read from the session data in Redis: no database read.
    """
    session: Session!
  }
`
