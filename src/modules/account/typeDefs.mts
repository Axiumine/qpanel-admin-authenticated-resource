export const typeDefs = /* GraphQL */ `
  """
  The admin account, as far as the signed-in admin may see it.
  """
  type Me {
    """
    The address the admin signs in with.
    """
    email: String!
  }

  extend type Query {
    """
    The admin behind this session. Read from the session data in Redis: no database read.
    """
    me: Me!
  }
`
