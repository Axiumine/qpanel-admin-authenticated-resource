import type { AppRedis } from '../../src/context.mts'

export interface FakeRedisOptions {
  /** Hashes by Redis key, as `hGetAll` returns them. The fake owns a copy: `hDel` and `del` change it. */
  readonly hashes?: Readonly<Record<string, Readonly<Record<string, string>>>>
  /** Remaining TTL in seconds by Redis key (`-2` when absent, as Redis answers). */
  readonly ttls?: Readonly<Record<string, number>>
  /** What `incr` finds under a key before it counts: a limiter already near its ceiling. */
  readonly counters?: Readonly<Record<string, number>>
  /** Makes `ping` reject. */
  readonly pingFails?: boolean
  /** Makes `hGetAll` reject. */
  readonly failReads?: boolean
  /** Makes `del` reject: a revocation that fails half-way. */
  readonly failDeletes?: boolean
}

export interface FakeRedis extends AppRedis {
  /** Every command, as `name key` (`name key field` for a hash field), in order. The keys are the whole point of the assertions. */
  readonly calls: string[]
  /** The hash under `key` as it is now, or `undefined` when the key does not exist. Never logged. */
  hash(key: string): Record<string, string> | undefined
  /** The string under `key` as it is now, or `undefined`, with the seconds it was given to live. Never logged. */
  string(key: string): { readonly value: string; readonly expiresInSeconds: number } | undefined
  /** Adds the fields to the hash under `key`, as another service would while this one works. Not logged. */
  put(key: string, hash: Readonly<Record<string, string>>): void
  /** The seconds the last `expire` gave `key` to live, or `undefined` when none did. Never logged. */
  expiresIn(key: string): number | undefined
}

/** An in-memory stand-in for the commands the service uses, plus `ping`. Logs every call. */
export function createFakeRedis(options: FakeRedisOptions = {}): FakeRedis {
  const calls: string[] = []
  const hashes = new Map(Object.entries(options.hashes ?? {}).map(([key, hash]) => [key, { ...hash }]))
  const counters = new Map(Object.entries(options.counters ?? {}))
  const strings = new Map<string, { value: string; expiresInSeconds: number }>()
  const expirations = new Map<string, number>()

  return {
    calls,
    hash: (key) => {
      const hash = hashes.get(key)

      return hash === undefined ? undefined : { ...hash }
    },
    string: (key) => strings.get(key),
    put: (key, hash) => {
      hashes.set(key, { ...hashes.get(key), ...hash })
    },
    expiresIn: (key) => expirations.get(key),
    hSet(key, value) {
      calls.push(`hSet ${key}`)

      const hash = hashes.get(key) ?? {}

      hashes.set(key, { ...hash, ...value })

      return Promise.resolve(Object.keys(value).filter((field) => !(field in hash)).length)
    },
    hGetAll(key) {
      calls.push(`hGetAll ${key}`)

      return options.failReads === true ? Promise.reject(new Error('redis is down')) : Promise.resolve({ ...hashes.get(key) })
    },
    hGet(key, field) {
      calls.push(`hGet ${key} ${field}`)

      return Promise.resolve(hashes.get(key)?.[field] ?? null)
    },
    hKeys(key) {
      calls.push(`hKeys ${key}`)

      return Promise.resolve(Object.keys(hashes.get(key) ?? {}))
    },
    hDel(key, field) {
      calls.push(`hDel ${key} ${field}`)

      const hash = hashes.get(key)

      if (hash === undefined || !(field in hash)) return Promise.resolve(0)

      delete hash[field]
      if (Object.keys(hash).length === 0) hashes.delete(key)

      return Promise.resolve(1)
    },
    del(key) {
      calls.push(`del ${key}`)

      if (options.failDeletes === true) return Promise.reject(new Error('redis is down'))

      return Promise.resolve(hashes.delete(key) || strings.delete(key) ? 1 : 0)
    },
    set(key, value, setOptions) {
      calls.push(`set ${key}`)
      strings.set(key, { value, expiresInSeconds: setOptions.expiration.value })

      return Promise.resolve('OK')
    },
    ttl(key) {
      calls.push(`ttl ${key}`)

      return Promise.resolve(options.ttls?.[key] ?? -2)
    },
    incr(key) {
      calls.push(`incr ${key}`)

      const count = (counters.get(key) ?? 0) + 1

      counters.set(key, count)

      return Promise.resolve(count)
    },
    expire(key, seconds) {
      calls.push(`expire ${key}`)
      expirations.set(key, seconds)

      return Promise.resolve(true)
    },
    ping() {
      calls.push('ping')

      return options.pingFails === true ? Promise.reject(new Error('redis is down')) : Promise.resolve('PONG')
    }
  }
}
