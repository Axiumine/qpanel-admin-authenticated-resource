export const typeDefs = /* GraphQL */ `
  extend type Mutation {
    """
    The plaintext of the secret with this id (the secretId of a management account), which is the one place a stored password is
    ever answered. A mutation, so nothing caches it. At most 30 calls a minute per admin (RATE_LIMITED, counted before anything is
    read); every successful call is written to the audit trail (secret_revealed, with the secret's id and never the value). If the
    audit row cannot be written, nothing is answered. Errors: NOT_FOUND (no such secret, or an id that is no UUID), RATE_LIMITED,
    INTERNAL_SERVER_ERROR (the secret cannot be decrypted, or the audit row cannot be written: nothing says which).
    """
    revealSecret(id: ID!): String!
  }
`
