import { ERROR_DEFINITIONS, type ErrorCode } from './codes.mts'

/**
 * The one error a resolver, a middleware or a service function throws on purpose. It carries a code and nothing else:
 * the message is the code's fixed message (`ERROR_DEFINITIONS`), so there is no argument to put data into.
 *
 * Anything that is not an `AppError` (and not one of the few foreign errors `classifyError` knows) reaches the client as
 * `INTERNAL_SERVER_ERROR`, and its real cause goes to the log through the reporter.
 *
 * Field-level validation messages are a later extension: they would be a typed list of field names and rule codes on this
 * class, never free text.
 */
export class AppError extends Error {
  readonly code: ErrorCode

  constructor(code: ErrorCode) {
    super(ERROR_DEFINITIONS[code].message)
    this.name = 'AppError'
    this.code = code
  }

  /** The HTTP status of this error when it is raised outside GraphQL execution. */
  get status(): number {
    return ERROR_DEFINITIONS[this.code].status
  }
}
