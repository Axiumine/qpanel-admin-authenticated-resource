import { unwrapResolverError } from '@apollo/server/errors'
import type { GraphQLFormattedError } from 'graphql'

import { classifyError } from './classify.mts'
import { type ErrorCode, toFormattedError } from './codes.mts'
import type { ErrorReporter } from './report.mts'

/**
 * The codes Apollo Server puts on the errors of its own pipeline, and the code each becomes. Everything not listed here
 * (an unknown code, no code at all) is a bug in this service and is masked as `INTERNAL_SERVER_ERROR`. A `Map`, because
 * the key comes from an error and an object lookup would walk the prototype chain.
 */
const APOLLO_CODES = new Map<unknown, ErrorCode>([
  ['BAD_USER_INPUT', 'BAD_USER_INPUT'],
  ['BAD_REQUEST', 'BAD_REQUEST'],
  ['GRAPHQL_PARSE_FAILED', 'BAD_REQUEST'],
  ['GRAPHQL_VALIDATION_FAILED', 'BAD_REQUEST'],
  ['OPERATION_RESOLUTION_FAILURE', 'BAD_REQUEST']
])

/**
 * Apollo's `formatError`: every GraphQL error leaves this service as a code and the code's fixed message, with no path, no
 * location, no stack, no extension, and no text of the original. That text is where a SQL fragment, a value that broke a
 * constraint or a parser's "did you mean" would travel.
 *
 * - An `AppError`, a `RateLimitError` or an error with a status the stack knows: its own code.
 * - An error of Apollo's own pipeline (a syntax error, a validation error, a variable that does not coerce): the code that
 *   matches, `BAD_REQUEST` or `BAD_USER_INPUT`.
 * - Anything else: `INTERNAL_SERVER_ERROR`, and the ORIGINAL error (the resolver's, unwrapped from graphql-js' wrapper) goes
 *   to `report`. This is the only place an unknown error is reported from inside GraphQL.
 */
export function createFormatError(
  report: ErrorReporter
): (formatted: GraphQLFormattedError, error: unknown) => GraphQLFormattedError {
  return (formatted, error) => {
    const original = unwrapResolverError(error)
    const known = classifyError(original)

    if (known !== 'INTERNAL_SERVER_ERROR') return toFormattedError(known)

    const fromApollo = APOLLO_CODES.get(formatted.extensions?.['code'])

    if (fromApollo !== undefined) return toFormattedError(fromApollo)

    report(original)

    return toFormattedError('INTERNAL_SERVER_ERROR')
  }
}
