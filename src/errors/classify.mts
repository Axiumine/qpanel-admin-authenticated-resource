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
 * The SQLSTATEs PostgreSQL answers for a mistake of the caller, and the code each becomes. The one place that reads them, so a
 * resolver never looks at a driver error: it lets the statement run and the error classifies itself.
 *
 * - `23505` unique violation (a name taken), `23503` foreign key violation, `23001` restrict violation (a delete that a row
 *   still referencing it refuses: PostgreSQL raises `23001` for `ON DELETE RESTRICT` and `23503` for the default `NO ACTION`):
 *   `CONFLICT`;
 * - `23514` check violation, `22001` a value too long for its column: `BAD_USER_INPUT`. The modules validate first, so these
 *   only fire for what a module's own rules let through.
 *
 * A `Map`, because the key comes from an error.
 */
const SQLSTATE_CODES = new Map<unknown, ErrorCode>([
  ['23505', 'CONFLICT'],
  ['23503', 'CONFLICT'],
  ['23001', 'CONFLICT'],
  ['23514', 'BAD_USER_INPUT'],
  ['22001', 'BAD_USER_INPUT']
])

/**
 * The code of whatever was thrown. An `AppError` says its own; qpanel-common's `RateLimitError` is `RATE_LIMITED`; an error
 * that carries an HTTP `status` the stack knows (the body parser's 400 and 413) maps by it; a driver error that carries one of
 * the SQLSTATEs above maps by its `code`; everything else is `INTERNAL_SERVER_ERROR`, which is the only code whose cause the
 * caller reports.
 *
 * ⚠️ Nothing of the error but its class, its `status` and its `code` is read: its message and its stack never reach a response.
 */
export function classifyError(error: unknown): ErrorCode {
  if (error instanceof AppError) return error.code
  if (error instanceof RateLimitError) return 'RATE_LIMITED'

  const { status, code } = (error ?? {}) as { status?: unknown; code?: unknown }

  return STATUS_CODES.get(status) ?? SQLSTATE_CODES.get(code) ?? 'INTERNAL_SERVER_ERROR'
}
