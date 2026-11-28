import { captureException } from '@sentry/node'

/** What is told about an error that is masked from the client: whatever the reporter can safely write down. */
export type ErrorReporter = (error: unknown) => void

export interface ErrorSummary {
  /** The class name of an `Error`, otherwise the `typeof` of what was thrown. */
  readonly name: string
  /** A string `code` the error carries (a PostgreSQL SQLSTATE such as `23505`, a Node `ECONNREFUSED`), when it has one. */
  readonly code?: string
}

/**
 * The name and the code of an error, and nothing else. ⚠️ **Never the message and never the stack**: a driver's message
 * quotes the value that broke a constraint, and a stack repeats the message. A name and a code say what kind of failure it
 * was, which is what a first look at the log needs; the operator who wants more reproduces it.
 */
export function summarizeError(error: unknown): ErrorSummary {
  const name = error instanceof Error ? error.name : typeof error
  const code = (error as { code?: unknown } | null | undefined)?.code

  return typeof code === 'string' ? { name, code } : { name }
}

/**
 * The reporter of this service: one line per masked error, written to stderr (systemd and the CI log keep it), and the error
 * to Sentry. An expected refusal never comes here.
 *
 * ⚠️ **Only the error goes to Sentry**, with no tag, extra or request data, and `sentry.mts` takes every message out of the event
 * before it leaves. Without a `DSN` the SDK is never started and the capture does nothing.
 */
export const logError: ErrorReporter = (error) => {
  console.error('Unhandled error', summarizeError(error))
  captureException(error)
}
