import { type ExecException, execFile } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { withholdText } from '@axiumine/qpanel-common/observability/sentry'
import * as Sentry from '@sentry/node'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import type { OpenDatastores } from '../../src/datastores.mts'
import { AppError } from '../../src/errors/appError.mts'
import { createFormatError } from '../../src/errors/format.mts'
import { logError } from '../../src/errors/report.mts'
import { exitAfterFlush, FLUSH_TIMEOUT_MS, type SentryApi, startSentry, watchUncaught } from '../../src/errors/sentry.mts'
import { main } from '../../src/main.mts'
import { GraphQLError } from '../support/graphql.mts'

const DSN = 'https://public@127.0.0.1:9/1'

/** A stand-in for the part of the SDK `startSentry` uses. */
function fakeSentry() {
  return {
    init: vi.fn(),
    httpIntegration: vi.fn(() => ({ name: 'Http' })),
    onUnhandledRejectionIntegration: vi.fn(() => ({ name: 'OnUnhandledRejection' }))
  }
}

/** An error event that says things in every place text can sit. */
function talkativeEvent(): Sentry.ErrorEvent {
  return {
    type: undefined,
    environment: 'staging',
    message: 'Tr0ub4dor in a message',
    logentry: { message: 'Tr0ub4dor in a log entry' },
    extra: { __serialized__: { note: 'Tr0ub4dor in an object' } },
    breadcrumbs: [{ message: 'Tr0ub4dor in a breadcrumb' }],
    request: { url: 'https://host.test/x' },
    user: { id: 'Tr0ub4dor' },
    exception: {
      values: [
        { type: 'Error', value: 'Tr0ub4dor in the cause', stacktrace: { frames: [{ function: 'reveal', lineno: 3 }] } },
        { type: 'TypeError', value: 'Tr0ub4dor in the error' }
      ]
    }
  }
}

const SAID_NOTHING = {
  type: undefined,
  environment: 'staging',
  exception: {
    values: [
      { type: 'Error', value: '[Filtered]', stacktrace: { frames: [{ function: 'reveal', lineno: 3 }] } },
      { type: 'TypeError', value: '[Filtered]' }
    ]
  }
}

describe('withholdText', () => {
  it('replaces every exception message and drops every other text, the request and the user, keeping the class and the frames', () => {
    expect(withholdText(talkativeEvent())).toStrictEqual(SAID_NOTHING)
  })

  it('adds no exception to an event without one, and leaves the event it was given alone', () => {
    const event: Sentry.ErrorEvent = { type: undefined, message: 'text', level: 'error' }

    expect(withholdText(event)).toStrictEqual({ type: undefined, level: 'error' })
    expect(event.message).toBe('text')
  })
})

describe('startSentry', () => {
  it.each([
    ['no DSN', {}],
    ['an empty DSN', { DSN: '', NODE_ENV: 'production' }]
  ])('does nothing with %s', (_label, env) => {
    const sentry = fakeSentry()

    startSentry(env, sentry as unknown as SentryApi)

    expect(sentry.init).not.toHaveBeenCalled()
    expect(sentry.httpIntegration).not.toHaveBeenCalled()
    expect(sentry.onUnhandledRejectionIntegration).not.toHaveBeenCalled()
  })

  it('initialises the SDK with the shared options of the DSN and the environment, and a silent rejection handler', () => {
    const sentry = fakeSentry()

    startSentry({ DSN, NODE_ENV: 'staging' }, sentry as unknown as SentryApi)

    expect(sentry.httpIntegration).toHaveBeenCalledExactlyOnceWith({
      maxIncomingRequestBodySize: 'none',
      trackIncomingRequestsAsSessions: false
    })
    expect(sentry.onUnhandledRejectionIntegration).toHaveBeenCalledExactlyOnceWith({ mode: 'none' })
    expect(sentry.init).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        dsn: DSN,
        environment: 'staging',
        integrations: expect.any(Function),
        enableLogs: false,
        enableMetrics: false
      })
    )
  })

  it('keeps the default integrations of the SDK but the one that counts sessions, then adds its two', () => {
    const sentry = fakeSentry()

    startSentry({ DSN, NODE_ENV: 'staging' }, sentry as unknown as SentryApi)

    const [[options]] = sentry.init.mock.calls as unknown as [
      [{ integrations: (defaults: { name: string }[]) => { name: string }[] }]
    ]

    expect(options.integrations([{ name: 'ProcessSession' }, { name: 'Default' }])).toStrictEqual([
      { name: 'Default' },
      { name: 'Http' },
      { name: 'OnUnhandledRejection' }
    ])
  })

  it('withholds the text of an event and then scrubs it, before it is sent', () => {
    const sentry = fakeSentry()

    startSentry({ DSN, NODE_ENV: 'staging' }, sentry as unknown as SentryApi)

    const [[options]] = sentry.init.mock.calls as unknown as [[{ beforeSend: (event: Sentry.ErrorEvent) => unknown }]]

    expect(options.beforeSend(talkativeEvent())).toStrictEqual(SAID_NOTHING)
  })

  it('never sends a transaction', () => {
    const sentry = fakeSentry()

    startSentry({ DSN, NODE_ENV: 'staging' }, sentry as unknown as SentryApi)

    const [[options]] = sentry.init.mock.calls as unknown as [[{ beforeSendTransaction: (event: unknown) => unknown }]]

    expect(options.beforeSendTransaction({ type: 'transaction', transaction: 'POST /' })).toBeNull()
  })
})

describe('exitAfterFlush', () => {
  it('waits two seconds at most for the events still held', () => {
    expect(FLUSH_TIMEOUT_MS).toBe(2000)
  })

  it('exits with the code only after the flush answered', async () => {
    let release: (sent: boolean) => void = () => undefined
    const flush = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          release = resolve
        })
    )
    const exit = vi.fn()
    const exited = exitAfterFlush(0, { flush, exit })

    await new Promise((resolve) => setImmediate(resolve))
    expect(flush).toHaveBeenCalledExactlyOnceWith(2000)
    expect(exit).not.toHaveBeenCalled()
    release(true)
    await exited

    expect(exit).toHaveBeenCalledExactlyOnceWith(0)
  })

  it('exits even when the flush fails', async () => {
    const exit = vi.fn()

    await expect(exitAfterFlush(1, { flush: () => Promise.reject(new Error('no transport')), exit })).rejects.toThrow(
      'no transport'
    )
    expect(exit).toHaveBeenCalledExactlyOnceWith(1)
  })
})

describe('watchUncaught', () => {
  it.each(['unhandledRejection', 'uncaughtException'])('logs a name and a code, flushes and exits 1 on %s', async (event) => {
    const done: unknown[] = []
    const written = vi.spyOn(console, 'error').mockImplementation((...line: unknown[]) => {
      done.push(line)
    })
    const emitter = new EventEmitter()

    try {
      watchUncaught(emitter, {
        flush: (timeout) => {
          done.push(`flush ${String(timeout)}`)

          return Promise.resolve(true)
        },
        exit: (code) => {
          done.push(`exit ${String(code)}`)
        }
      })
      emitter.emit(event, Object.assign(new TypeError('Tr0ub4dor'), { code: 'ERR_MADE_UP' }), 'the second argument Node adds')
      await new Promise((resolve) => setImmediate(resolve))
    } finally {
      written.mockRestore()
    }

    expect(done).toStrictEqual([['Unhandled error', { name: 'TypeError', code: 'ERR_MADE_UP' }], 'flush 2000', 'exit 1'])
  })
})

// A process of its own, wired as src/index.mts is (test/support/crashChild.mts), so that what answers is Node, the service and the
// SDK's own handlers together. Its events go to a collector on the loopback.
describe('an error nothing caught, in a process of its own', () => {
  const CHILD = fileURLToPath(new URL('../support/crashChild.mts', import.meta.url))
  const received: string[] = []
  const collector = createServer((request, response) => {
    let body = ''

    request
      .setEncoding('utf8')
      .on('data', (chunk: string) => {
        body += chunk
      })
      .on('end', () => {
        received.push(body)
        response.end('{}')
      })
  })

  beforeAll(async () => {
    await new Promise<void>((resolve) => collector.listen(0, '127.0.0.1', resolve))
  })

  afterAll(() => {
    collector.close()
  })

  /** Runs the child, which must end badly, and answers how. */
  const run = (failure: string, env: NodeJS.ProcessEnv) =>
    promisify(execFile)(process.execPath, ['--no-deprecation', CHILD, failure], { env, timeout: 20_000 }).then(
      () => {
        throw new Error('the child ended with exit 0')
      },
      (error: unknown) => {
        const { code, stdout, stderr } = error as ExecException

        return { code, stdout, stderr }
      }
    )

  it.each([
    ['rejection', 'without', 0],
    ['exception', 'without', 0],
    ['rejection', 'with', 1],
    ['exception', 'with', 1]
  ])('ends it with exit 1 and one line (%s, %s a DSN)', async (failure, dsn, events) => {
    const { port } = collector.address() as AddressInfo

    received.length = 0

    const ended = await run(failure, {
      NODE_ENV: 'test',
      ...(dsn === 'with' ? { DSN: `http://public@127.0.0.1:${String(port)}/1` } : {})
    })

    expect(ended).toStrictEqual({
      code: 1,
      stdout: '',
      stderr: "Unhandled error { name: 'TypeError', code: 'ERR_MADE_UP' }\n"
    })
    // The event left before the process did, and without a word of the error.
    expect(received.join('\n').split('{"type":"event"')).toHaveLength(events + 1)
    expect(received.join('\n')).not.toContain('Tr0ub4dor')
  })
})

// The SDK itself, the real `beforeSend` and a transport that keeps the envelopes in memory: nothing leaves the process. The tests
// of this block run in order: the SDK is started once and stays.
describe('with the real SDK', () => {
  const processEvents = ['uncaughtException', 'unhandledRejection'] as const
  const before = new Map(processEvents.map((event) => [event, process.listeners(event)]))
  const envelopes: unknown[] = []
  const sdk: SentryApi = {
    init: (options) =>
      Sentry.init({
        ...options,
        transport: () => ({
          send: (envelope) => {
            envelopes.push(envelope)

            return Promise.resolve({})
          },
          flush: () => Promise.resolve(true)
        })
      }),
    httpIntegration: Sentry.httpIntegration,
    onUnhandledRejectionIntegration: Sentry.onUnhandledRejectionIntegration
  }
  const quiet = { info: () => undefined, error: () => undefined }
  const never: OpenDatastores = () => Promise.reject(new Error('not reached'))

  /** The event items of every envelope sent so far. */
  async function sentEvents(): Promise<{ exception?: { values?: { type?: string; value?: string }[] } }[]> {
    await Sentry.flush(FLUSH_TIMEOUT_MS)

    return (envelopes as [unknown, [{ type: string }, object][]][]).flatMap(([, items]) =>
      items.filter(([header]) => header.type === 'event').map(([, event]) => event)
    )
  }

  beforeAll(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
  })

  // The SDK's process listeners go with the tests that needed them.
  afterAll(async () => {
    await Sentry.close()
    for (const event of processEvents) {
      for (const listener of process.listeners(event)) {
        if (!before.get(event)?.includes(listener)) process.removeListener(event, listener)
      }
    }
    vi.restoreAllMocks()
  })

  it('starts nothing and sends nothing without a DSN', async () => {
    startSentry({ NODE_ENV: 'test' }, sdk)
    logError(new Error('nobody receives this'))
    await main({}, never, quiet)

    expect(Sentry.getClient()).toBeUndefined()
    await expect(sentEvents()).resolves.toEqual([])
  })

  it('sends nothing for a refusal', async () => {
    startSentry({ DSN, NODE_ENV: 'test' }, sdk)
    const format = createFormatError(logError)
    const refused = new GraphQLError('Conflict', { originalError: new AppError('CONFLICT'), path: ['client'] })

    format({ message: 'Conflict' }, refused)

    expect(Sentry.getClient()).toBeDefined()
    await expect(sentEvents()).resolves.toEqual([])
  })

  it('sends one event for a masked failure, with its class and none of its text', async () => {
    const failure = new TypeError('the password Tr0ub4dor&3 broke a constraint', { cause: new Error('cause Tr0ub4dor') })

    createFormatError(logError)({ message: 'ignored' }, new GraphQLError('x', { originalError: failure, path: ['reveal'] }))

    const events = await sentEvents()

    expect(events).toHaveLength(1)
    expect(events[0]?.exception?.values?.map(({ type, value }) => [type, value])).toEqual([
      ['Error', '[Filtered]'],
      ['TypeError', '[Filtered]']
    ])
    expect(JSON.stringify(envelopes)).not.toContain('Tr0ub4dor')
  })

  it('sends nothing of a thrown value that is not an Error', async () => {
    const earlier = (await sentEvents()).length

    logError({ note: 'Tr0ub4dor in an object' })

    await expect(sentEvents()).resolves.toHaveLength(earlier + 1)
    expect(JSON.stringify(envelopes)).not.toContain('Tr0ub4dor')
  })

  it('sends a failed boot', async () => {
    const earlier = (await sentEvents()).length

    await expect(main({}, never, quiet)).resolves.toBeUndefined()

    const events = await sentEvents()

    expect(events).toHaveLength(earlier + 1)
    expect(events.at(-1)?.exception?.values?.map(({ type }) => type)).toContain('ConfigError')
  })
})
