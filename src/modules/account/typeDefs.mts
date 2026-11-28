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

  """
  What changePassword did besides changing the password.
  """
  type PasswordChange {
    """
    How many other sessions the change ended.
    """
    endedSessions: Int!

    """
    True when the caller's own session ended too (an access token minted before the session carried its login family cannot be
    spared). The SPA then leaves the session, as for any sign-out.
    """
    signedOut: Boolean!
  }

  extend type Query {
    """
    The admin behind this session. Read from the session data in Redis: no database read.
    """
    me: Me!
  }

  extend type Mutation {
    """
    Changes the admin's password. Every other session of the admin ends; this one stays signed in. Errors: INVALID_PASSWORD (the
    current password is wrong), WEAK_PASSWORD (the new one breaks the policy), RATE_LIMITED.
    """
    changePassword(currentPassword: String!, newPassword: String!): PasswordChange!
  }
`
