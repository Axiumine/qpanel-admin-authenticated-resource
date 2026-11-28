import type { EventEmitter } from 'node:events'

import type * as Sentry from '@sentry/node'
import { buildSentryOptions } from '@thedoctorweb_agency/qpanel-common/observability/sentry'

import { logError } from './report.mts'

/** How long a process about to end waits for the Sentry events it still holds. */
export const FLUSH_TIMEOUT_MS = 2000

/** What starting Sentry takes of `@sentry/node`: `index.mts` hands in the SDK, a test its own. */
export type SentryApi = Pick<typeof Sentry, 'init' | 'httpIntegration' | 'onUnhandledRejectionIntegration'>

/** What replaces the message of every exception that is sent. */
export const WITHHELD = '[Filtered]'

// TODO(common): move `withholdText` into qpanel-common (`observability/sentry`), in place of every service's copy.
/**
 * An event without anything an error or a library said in words, and without the request and the user: no message of an
 * exception, no message, extra or breadcrumb. What is left says what kind of failure it was and where: the exception's class, the
 * stack frames, the runtime (parent ADR-028).
 *
 * ⚠️ **This service is the vault, so no text leaves it** (`report.mts`: never the message in a log, for the same reason). A
 * driver's message quotes the value that broke a constraint, a mail failure can name its recipient, and qpanel-common's scrubber
 * removes only what has a name or a shape it knows: a stored password in the middle of a sentence has neither.
 */
export function withholdText(event: Sentry.ErrorEvent): Sentry.ErrorEvent {
  const sent: Sentry.ErrorEvent = { ...event }
  const values = event.exception?.values

  delete sent.message
  delete sent.logentry
  delete sent.extra
  delete sent.breadcrumbs
  delete sent.request
  delete sent.user
  if (values !== undefined) sent.exception = { values: values.map((exception) => ({ ...exception, value: WITHHELD })) }

  return sent
}

/**
 * Starts Sentry when the environment names a `DSN`, and does nothing otherwise. The options and the scrubber are
 * qpanel-common's, and `withholdText` runs before the scrubber on every error event, whoever captured it (this service,
 * koa-utils' Redis client, the SDK's own process handlers).
 *
 * ⚠️ **The SDK prints nothing of what nothing caught.** Its rejection handler is told `mode: 'none'` (the other modes write the
 * reason, with its message and stack, to stderr), and its exception handler stays quiet because `watchUncaught` listens too. Ending
 * the process is `watchUncaught`'s: with the SDK's handlers alone, a `DSN` would leave a rejection swallowed.
 */
export function startSentry(env: NodeJS.ProcessEnv, sentry: SentryApi): void {
  const options = buildSentryOptions({ dsn: env['DSN'], environment: env['NODE_ENV'] }, sentry.httpIntegration)

  if (options === undefined) return

  const quietRejections = sentry.onUnhandledRejectionIntegration({ mode: 'none' })

  sentry.init({
    ...options,
    integrations: [...options.integrations, quietRejections],
    beforeSend: (event) => options.beforeSend(withholdText(event)),
    // No tracing: `SENTRY_TRACES_SAMPLE_RATE` alone would turn it on, and `withholdText` never reads a transaction.
    beforeSendTransaction: () => null
  })
}

export interface ExitDeps {
  /** `Sentry.flush`: resolves at once when Sentry was never started. */
  readonly flush: (timeout: number) => PromiseLike<boolean>
  readonly exit: (code: number) => void
}

/** Ends the process with `code`, after the events still held had `FLUSH_TIMEOUT_MS` to leave. */
export async function exitAfterFlush(code: number, { flush, exit }: ExitDeps): Promise<void> {
  try {
    await flush(FLUSH_TIMEOUT_MS)
  } finally {
    exit(code)
  }
}

/**
 * Takes over what nothing caught, on `emitter` (the process): an unhandled rejection and an uncaught exception each go to
 * `logError` (one line, a name and a code), then the process exits 1 after the flush, with a `DSN` or without. Call it before
 * anything that can fail.
 */
export function watchUncaught(emitter: Pick<EventEmitter, 'on'>, deps: ExitDeps): void {
  const onUncaught = (error: unknown): void => {
    logError(error)
    void exitAfterFlush(1, deps)
  }

  emitter.on('unhandledRejection', onUncaught)
  emitter.on('uncaughtException', onUncaught)
}
