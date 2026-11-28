// A process wired as src/index.mts is, which then fails the way its argument says. `test/unit/sentry.test.mts` runs it, with a
// `DSN` and without, to see what Node, the service and the Sentry SDK do together.
import * as Sentry from '@sentry/node'

import { startSentry, watchUncaught } from '../../src/errors/sentry.mts'

watchUncaught(process, { flush: Sentry.flush, exit: (code) => process.exit(code) })
startSentry(process.env, Sentry)

// What keeps the process up, as the server does: an error nobody acts on leaves it running until the test gives up.
setInterval(() => undefined, 1000)

const failure = Object.assign(new TypeError('the password Tr0ub4dor stays out of the log'), { code: 'ERR_MADE_UP' })

if (process.argv[2] === 'rejection') void Promise.reject(failure)
else
  setImmediate(() => {
    throw failure
  })
