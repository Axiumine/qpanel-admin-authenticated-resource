import type { GraphQLFormattedError } from 'graphql'

/**
 * Every error that leaves this service is one of these: a `code` the client branches on, and the one fixed `message` the
 * code owns. Nothing else crosses the boundary: no stack, no SQL text, no field value, no driver message. A message is a
 * constant of this table, so a message cannot carry data by construction.
 *
 * `status` is the HTTP status of an error raised outside GraphQL execution (authentication, the method check, the body
 * parser, the router). An error raised inside a resolver travels in the `errors` array of a 200 response, as GraphQL does,
 * and the client branches on `extensions.code` alone.
 *
 * ⚠️ **The codes are a contract with the SPA** (its urql `authExchange` and its error screens). Never rename one; a new
 * one is added here, with its fixed message, and in the README table, in the same change.
 */
export const ERROR_DEFINITIONS = {
  /**
   * No `Authorization: Bearer access:<uuid>` header, a malformed one, or a token no live session backs (expired or revoked).
   * The one code the SPA's `authExchange` refreshes on. 498 is the blueprint's "refresh and retry" status.
   */
  UNAUTHENTICATED: { status: 498, message: 'Authentication required' },
  /** The session is valid but is not the admin's. There is one tier, so this is a defence in depth that should never fire. */
  FORBIDDEN: { status: 403, message: 'Forbidden' },
  /** The request is not a well-formed GraphQL request: bad JSON, a syntax error, a document that fails validation. */
  BAD_REQUEST: { status: 400, message: 'Bad request' },
  /** An argument or a variable has a value the operation refuses. Domain modules raise it. */
  BAD_USER_INPUT: { status: 400, message: 'Invalid input' },
  /** No such route, or no such row. */
  NOT_FOUND: { status: 404, message: 'Not found' },
  /** The GraphQL endpoint is POST only. */
  METHOD_NOT_ALLOWED: { status: 405, message: 'Method not allowed' },
  /** The password the caller sent as "current" is not the admin's. One code for `changePassword` and `requestEmailChange`; a refusal is audited. */
  INVALID_PASSWORD: { status: 400, message: 'Invalid password' },
  /**
   * `revealSecret` was asked and the password was not typed within the last ten minutes (qpanel-common's `passwordCheck`). The SPA asks for
   * the password, sends it to `confirmPassword` and asks again. Nothing was revealed and nothing was audited.
   */
  PASSWORD_REQUIRED: { status: 403, message: 'Password required' },
  /** The new password breaks the policy (`checkPassword`). The SPA checks the same policy before it sends, and shows its own words. */
  WEAK_PASSWORD: { status: 400, message: 'Password does not meet the policy' },
  /** The change conflicts with the current state: a unique name taken, a row still referenced. */
  CONFLICT: { status: 409, message: 'Conflict' },
  /** The request body is over the parser's limit. */
  PAYLOAD_TOO_LARGE: { status: 413, message: 'Payload too large' },
  /** A rate limit of qpanel-common (`revealSecret`, ...) is over its ceiling. */
  RATE_LIMITED: { status: 429, message: 'Too many requests' },
  /** The server cannot send mail: `SOCKETLABS_SERVER_ID`, `SOCKETLABS_SERVER_APIKEY` or `EMAIL_FROM` is not set. `requestEmailChange` says so after the password check. */
  MAIL_UNAVAILABLE: { status: 503, message: 'Email is not available' },
  /** A mail of an email change was refused by SocketLabs. The pending change is cancelled; the cause is reported as a SocketLabs result name. */
  MAIL_FAILED: { status: 502, message: 'The email could not be sent' },
  /** OpenStreetMap's place search did not answer, or answered something that is no list of places. The cause is reported by name. */
  GEOCODER_UNAVAILABLE: { status: 502, message: 'The place search is not available' },
  /** Anything else: a bug, a datastore failure, a thrown string. Masked: the cause is reported to the log, never to the client. */
  INTERNAL_SERVER_ERROR: { status: 500, message: 'Internal server error' }
} as const satisfies Record<string, { readonly status: number; readonly message: string }>

export type ErrorCode = keyof typeof ERROR_DEFINITIONS

/** The error exactly as it goes on the wire: the code and its fixed message, and nothing else. */
export function toFormattedError(code: ErrorCode): GraphQLFormattedError {
  return { message: ERROR_DEFINITIONS[code].message, extensions: { code } }
}

/** The body of a response to a request that failed outside GraphQL execution: the GraphQL shape, so urql reads it as it reads any other. */
export function toErrorBody(code: ErrorCode): { errors: GraphQLFormattedError[] } {
  return { errors: [toFormattedError(code)] }
}
