import { RateLimitError } from '@thedoctorweb_agency/qpanel-common/session/errors'

import { AppError } from './appError.mts'
import type { ErrorCode } from './codes.mts'

/**
 * The HTTP statuses of the errors the stack itself raises (the body parser's, Apollo's plain-text answers) and the code
 * each one becomes. A `Map`, not an object: a lookup by an unknown value must not walk the prototype chain.
 */
const STATUS_CODES = new Map<unknown, ErrorCode>([
  [400, 'BAD_REQUEST'],
  [413, 'PAYLOAD_TOO_LARGE'],
  [415, 'BAD_REQUEST']
])

/**
 * The code of whatever was thrown. An `AppError` says its own; qpanel-common's `RateLimitError` is `RATE_LIMITED`; an error
 * that carries an HTTP `status` the stack knows (the body parser's 400 and 413) maps by it; everything else is
 * `INTERNAL_SERVER_ERROR`, which is the only code whose cause the caller reports.
 *
 * ⚠️ Nothing of the error but its class and its `status` is read: its message and its stack never reach a response.
 */
export function classifyError(error: unknown): ErrorCode {
  if (error instanceof AppError) return error.code
  if (error instanceof RateLimitError) return 'RATE_LIMITED'

  return STATUS_CODES.get((error as { status?: unknown } | null | undefined)?.status) ?? 'INTERNAL_SERVER_ERROR'
}
