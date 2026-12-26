import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { openDatastores } from '../../src/datastores.mts'
import type * as SentryModule from '../../src/errors/sentry.mts'
import type { loadFromInfisical } from '../../src/infisical.mts'
import type { main } from '../../src/main.mts'
import type { RunningServer } from '../../src/server.mts'

// src/index.mts imported in this process, with the SDK, the env files, Infisical, the Sentry start, the datastores and `main`
// replaced: what is left is the entry's own wiring, over the real process handlers. `process.on`, `process.once` and
// `process.exit` are spied on, so that no handler of the service stays on the test's worker.
const { envFiles, load, start, boot, open, sentry } = vi.hoisted(() => ({
  envFiles: vi.fn<() => string[]>(),
  load: vi.fn<typeof loadFromInfisical>(),
  start: vi.fn<typeof SentryModule.startSentry>(),
  boot: vi.fn<typeof main>(),
  open: vi.fn<typeof openDatastores>(),
  sentry: { flush: vi.fn<(timeout: number) => Promise<boolean>>(), captureException: vi.fn<(error: unknown) => void>() }
}))

vi.mock('@sentry/node', () => sentry)
vi.mock('../../src/env.mts', () => ({ loadEnvFiles: envFiles }))
vi.mock('../../src/infisical.mts', () => ({ loadFromInfisical: load }))
vi.mock('../../src/errors/sentry.mts', async (importOriginal) => ({
  ...(await importOriginal<typeof SentryModule>()),
  startSentry: start
}))
vi.mock('../../src/datastores.mts', () => ({ openDatastores: open }))
vi.mock('../../src/main.mts', () => ({ main: boot }))

/** What the entry did to its surroundings, in order. */
let calls: string[] = []

function spies() {
  return {
    info: vi.spyOn(console, 'info').mockImplementation(() => undefined),
    error: vi.spyOn(console, 'error').mockImplementation(() => undefined),
    exit: vi.spyOn(process, 'exit').mockImplementation(() => undefined as never),
    on: vi.spyOn(process, 'on').mockImplementation(((event: string) => {
      calls.push(`on ${event}`)

      return process
    }) as never),
    once: vi.spyOn(process, 'once').mockImplementation(((event: string) => {
      calls.push(`once ${event}`)

      return process
    }) as never)
  }
}

let spy: ReturnType<typeof spies>
const { exitCode } = process
const stop = vi.fn<() => Promise<void>>()
const running = { stop } as unknown as RunningServer

beforeEach(() => {
  vi.resetModules()
  calls = []
  envFiles.mockReset().mockImplementation(() => {
    calls.push('env files')

    return []
  })
  load.mockReset().mockImplementation(() => {
    calls.push('infisical')

    return Promise.resolve()
  })
  start.mockReset().mockImplementation(() => {
    calls.push('sentry')
  })
  boot.mockReset().mockImplementation(() => {
    calls.push('main')

    return Promise.resolve(running)
  })
  stop.mockReset().mockResolvedValue(undefined)
  sentry.flush.mockReset().mockResolvedValue(true)
  sentry.captureException.mockReset()
  spy = spies()
})

afterEach(() => {
  vi.restoreAllMocks()
  process.exitCode = exitCode
})

const enter = () => import('../../src/index.mts')

/** The listeners the entry put on the process with `on` or `once`. */
function listener(method: 'on' | 'once', event: string): ((error?: unknown) => void) | undefined {
  const registered = spy[method].mock.calls as unknown as [string, (error?: unknown) => void][]

  return registered.find(([name]) => name === event)?.[1]
}

/** A promise a test settles when it wants to. */
function held<T>(): { promise: Promise<T>; release: (value: T) => void } {
  let release: (value: T) => void = () => undefined
  const promise = new Promise<T>((resolve) => {
    release = resolve
  })

  return { promise, release }
}

const SLOW = { timeout: 10_000 }

describe('index.mts', () => {
  it('takes over what nothing catches, loads the environment, starts Sentry, then the service, then waits for signals', async () => {
    const filled = held<undefined>()

    load.mockImplementation(() => {
      calls.push('infisical')

      return filled.promise
    })

    const entered = enter()

    await vi.waitFor(() => {
      expect(load).toHaveBeenCalledTimes(1)
    }, SLOW)
    expect(calls).toEqual(['on unhandledRejection', 'on uncaughtException', 'env files', 'infisical'])

    filled.release(undefined)
    await entered

    expect(calls).toEqual([
      'on unhandledRejection',
      'on uncaughtException',
      'env files',
      'infisical',
      'sentry',
      'main',
      'once SIGTERM',
      'once SIGINT'
    ])
    expect(envFiles).toHaveBeenCalledExactlyOnceWith()
    expect(load.mock.calls[0]?.[0]).toBe(process.env)
    expect(load.mock.calls[0]?.[1]).toBe(fetch)
    expect(start.mock.calls[0]?.[0]).toBe(process.env)
    // The SDK itself, which here is the stand-in.
    expect((start.mock.calls[0]?.[1] as unknown as { flush: unknown } | undefined)?.flush).toBe(sentry.flush)
    expect(boot.mock.calls[0]?.[0]).toBe(process.env)
    expect(boot.mock.calls[0]?.[1]).toBe(open)
    expect(boot.mock.calls[0]?.[2]).toBe(console)
    expect(process.exitCode).toBe(exitCode)
    expect(sentry.flush).not.toHaveBeenCalled()
    expect(spy.exit).not.toHaveBeenCalled()
  })

  it('prints the line that says which names Infisical set', async () => {
    load.mockImplementation((_env, _fetch, print) => {
      print('Infisical set PORT')

      return Promise.resolve()
    })

    await enter()

    expect(spy.info).toHaveBeenCalledExactlyOnceWith('Infisical set PORT')
  })

  it('says why a load failed, and exits 1 once the events have left, before anything else starts', async () => {
    const flushed = held<boolean>()

    sentry.flush.mockReturnValue(flushed.promise)
    load.mockRejectedValue(Object.assign(new TypeError('a made-up text nobody may print'), { code: 'ERR_MADE_UP' }))

    const entered = enter()

    await vi.waitFor(() => {
      expect(sentry.flush).toHaveBeenCalledExactlyOnceWith(2000)
    }, SLOW)
    expect(spy.error).toHaveBeenCalledExactlyOnceWith('Startup failed (TypeError ERR_MADE_UP)')
    expect(spy.exit).not.toHaveBeenCalled()
    expect(start).not.toHaveBeenCalled()
    expect(boot).not.toHaveBeenCalled()

    flushed.release(true)
    await entered

    expect(spy.exit).toHaveBeenCalledExactlyOnceWith(1)
  })

  it('sets exit code 1 and flushes when the service does not start, and waits for no signal', async () => {
    boot.mockResolvedValue(undefined)

    await enter()

    expect(process.exitCode).toBe(1)
    expect(sentry.flush).toHaveBeenCalledExactlyOnceWith(2000)
    expect(spy.once).not.toHaveBeenCalled()
    expect(spy.exit).not.toHaveBeenCalled()
  })

  it.each(['SIGTERM', 'SIGINT'])('stops the service on %s, then flushes and exits 0', async (signal) => {
    const stopped = held<undefined>()

    stop.mockReturnValue(stopped.promise)
    await enter()

    expect(stop).not.toHaveBeenCalled()

    listener('once', signal)?.()

    expect(stop).toHaveBeenCalledTimes(1)
    expect(sentry.flush).not.toHaveBeenCalled()
    expect(spy.exit).not.toHaveBeenCalled()

    stopped.release(undefined)

    await vi.waitFor(() => {
      expect(spy.exit).toHaveBeenCalledExactlyOnceWith(0)
    })
    expect(sentry.flush).toHaveBeenCalledExactlyOnceWith(2000)
  })

  it.each(['unhandledRejection', 'uncaughtException'])('ends the process on %s: one line, one event, exit 1', async (event) => {
    const failure = new TypeError('made up')

    await enter()
    listener('on', event)?.(failure)

    await vi.waitFor(() => {
      expect(spy.exit).toHaveBeenCalledExactlyOnceWith(1)
    })
    expect(spy.error).toHaveBeenCalledExactlyOnceWith('Unhandled error', { name: 'TypeError' })
    expect(sentry.captureException).toHaveBeenCalledExactlyOnceWith(failure)
    expect(sentry.flush).toHaveBeenCalledExactlyOnceWith(2000)
  })
})
