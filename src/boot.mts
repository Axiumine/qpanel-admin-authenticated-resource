import { InfisicalError } from '@axiumine/qpanel-common/config/infisical'
import { DatabaseConfigError } from '@axiumine/qpanel-common/db/createDatabase'
import { KeygripError, SessionInputError } from '@axiumine/qpanel-common/session/errors'

import { ConfigError } from './config.mts'
import { summarizeError } from './errors/report.mts'

/** The fixed messages of the failures a boot can raise on purpose. Never a path, a value or a driver's text. */
export const BOOT_MESSAGES = {
  MASTER_KEY_UNREADABLE:
    'The master key file cannot be read: check QPANEL_MASTER_KEY_PATH, that the file is a regular file (not a link), and that its mode is 0600.'
} as const

export type BootErrorCode = keyof typeof BOOT_MESSAGES

/** A failure the service refuses to start on, with the one message its code owns. */
export class BootError extends Error {
  readonly code: BootErrorCode

  constructor(code: BootErrorCode) {
    super(BOOT_MESSAGES[code])
    this.name = 'BootError'
    this.code = code
  }
}

/** The classes whose message is fixed and value-free, so it is safe to print as it is. */
const DESCRIBED_AS_THEY_ARE = [BootError, ConfigError, SessionInputError, KeygripError, DatabaseConfigError, InfisicalError]

/**
 * The one line a failed boot prints. The errors this service and qpanel-common raise on purpose have fixed, value-free
 * messages and are printed as they are; anything else (a driver, a socket) is reduced to its name and code, because a
 * driver's message quotes the host, the user or the connection string. `failed` says what failed: the boot, unless named.
 */
export function describeBootFailure(error: unknown, failed = 'Startup failed'): string {
  if (DESCRIBED_AS_THEY_ARE.some((type) => error instanceof type)) return (error as Error).message

  const { name, code } = summarizeError(error)

  return code === undefined ? `${failed} (${name})` : `${failed} (${name} ${code})`
}
