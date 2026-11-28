import type * as Sentry from '@sentry/node'
import { buildSentryOptions } from '@thedoctorweb_agency/qpanel-common/observability/sentry'

/** How long a process about to end waits for the Sentry events it still holds. */
export const FLUSH_TIMEOUT_MS = 2000

/** What starting Sentry takes of `@sentry/node`: `index.mts` hands in the SDK, a test its own. */
export type SentryApi = Pick<typeof Sentry, 'init' | 'httpIntegration' | 'onUnhandledRejectionIntegration'>

/** What replaces the message of every exception that is sent. */
export const WITHHELD = '[Filtered]'

/**
 * An event without anything an error or a library said in words: no message of an exception, no message, extra or breadcrumb.
 * What is left says what kind of failure it was and where: the exception's class, the stack frames, the runtime.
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
  if (values !== undefined) sent.exception = { values: values.map((exception) => ({ ...exception, value: WITHHELD })) }

  return sent
}

/**
 * Starts Sentry when the environment names a `DSN`, and does nothing otherwise. The options and the scrubber are
 * qpanel-common's, and `withholdText` runs before the scrubber on every error event, whoever captured it (this service,
 * koa-utils' Redis client, the SDK's own process handlers).
 *
 * ⚠️ **An unhandled rejection still ends the process** (`mode: 'strict'`). The SDK listens for it, and a listener is what stops
 * Node from ending the process: with the default mode a service with a `DSN` would carry on where the same service without one
 * stops.
 */
export function startSentry(env: NodeJS.ProcessEnv, sentry: SentryApi): void {
  const options = buildSentryOptions({ dsn: env['DSN'], environment: env['NODE_ENV'] }, sentry.httpIntegration)

  if (options === undefined) return

  const fatalRejections = sentry.onUnhandledRejectionIntegration({ mode: 'strict' })

  sentry.init({
    ...options,
    integrations: [...options.integrations, fatalRejections],
    beforeSend: (event) => options.beforeSend(withholdText(event))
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
