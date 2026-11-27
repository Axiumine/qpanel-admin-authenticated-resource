import type { AppRedis } from '../../src/context.mts'

export interface FakeRedisOptions {
  /** Hashes by Redis key, as `hGetAll` returns them. */
  readonly hashes?: Readonly<Record<string, Readonly<Record<string, string>>>>
  /** Remaining TTL in seconds by Redis key (`-2` when absent, as Redis answers). */
  readonly ttls?: Readonly<Record<string, number>>
  /** Makes `ping` reject (or `hGetAll` when `failReads`). */
  readonly pingFails?: boolean
  readonly failReads?: boolean
}

export interface FakeRedis extends AppRedis {
  /** Every command, as `name key`, in order. The keys are the whole point of the assertions. */
  readonly calls: string[]
}

/** An in-memory stand-in for the four commands plus `ping` the service uses. Logs every call. */
export function createFakeRedis(options: FakeRedisOptions = {}): FakeRedis {
  const calls: string[] = []

  return {
    calls,
    hGetAll(key) {
      calls.push(`hGetAll ${key}`)

      return options.failReads === true
        ? Promise.reject(new Error('redis is down'))
        : Promise.resolve({ ...options.hashes?.[key] })
    },
    ttl(key) {
      calls.push(`ttl ${key}`)

      return Promise.resolve(options.ttls?.[key] ?? -2)
    },
    incr(key) {
      calls.push(`incr ${key}`)

      return Promise.resolve(1)
    },
    expire(key) {
      calls.push(`expire ${key}`)

      return Promise.resolve(true)
    },
    ping() {
      calls.push('ping')

      return options.pingFails === true ? Promise.reject(new Error('redis is down')) : Promise.resolve('PONG')
    }
  }
}
