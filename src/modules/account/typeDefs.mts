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

    """
    Types the password again, so that revealSecret works for the next ten minutes. Answers true. Errors: INVALID_PASSWORD (wrong, audited),
    RATE_LIMITED, UNAUTHENTICATED.
    """
    confirmPassword(password: String!): Boolean!

    """
    Starts an email change: a notice goes to the current address and a confirmation link, valid for 24 hours, to the new one. The
    address changes only when the link is opened, and every session then ends. Answers true. Errors: BAD_USER_INPUT (not an address, or
    the current one), INVALID_PASSWORD, RATE_LIMITED, MAIL_UNAVAILABLE (this server cannot send mail), MAIL_FAILED.
    """
    requestEmailChange(newEmail: String!, currentPassword: String!): Boolean!
  }
`
