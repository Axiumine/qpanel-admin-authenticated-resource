import { describe, expect, it } from 'vitest'

import { readConfig } from '../../src/config.mts'
import { APPLICATION_NAME, createOpenDatastores, type DatastoreDrivers, type RedisConnection } from '../../src/datastores.mts'
import { validEnv } from '../support/config.mts'
import { createFakeDb } from '../support/fakeDb.mts'
import { createFakeRedis } from '../support/fakeRedis.mts'

const config = readConfig(validEnv())

interface Harness {
  readonly drivers: DatastoreDrivers
  readonly events: string[]
  readonly fake: ReturnType<typeof createFakeDb>
  readonly options: unknown[]
}

function harness(
  overrides: { connect?: () => Promise<void>; disconnect?: () => Promise<void>; load?: () => Promise<RedisConnection> } = {}
): Harness {
  const events: string[] = []
  const options: unknown[] = []
  const fake = createFakeDb()
  const destroy = fake.db.destroy.bind(fake.db)
  const redis: RedisConnection = {
    client: createFakeRedis(),
    connect: overrides.connect ?? (() => Promise.resolve(void events.push('connect'))),
    disconnect: overrides.disconnect ?? (() => Promise.resolve(void events.push('disconnect')))
  }

  fake.db.destroy = () => {
    events.push('destroy')

    return destroy()
  }

  return {
    events,
    fake,
    options,
    drivers: {
      redis: overrides.load ?? (() => Promise.resolve(redis)),
      createDatabase(opts) {
        options.push(opts)

        return fake.db
      }
    }
  }
}

describe('createOpenDatastores', () => {
  it('opens the pool with the app role URL, the application name and the reporter for pool errors, then connects Redis', async () => {
    const { drivers, events, options } = harness()
    const reported: unknown[] = []
    const report = (error: unknown): void => void reported.push(error)

    const stores = await createOpenDatastores(drivers)(config, report)

    // The size is a literal on purpose: the app role has 40 connections for the four services and their test runs.
    expect(options).toEqual([
      { connectionString: config.databaseUrl, max: 5, applicationName: APPLICATION_NAME, onPoolError: report }
    ])
    expect(APPLICATION_NAME).toBe('qpanel-admin-authenticated-resource')
    expect(events).toEqual(['connect'])
    expect(stores.redis).toBeDefined()
    expect(stores.db).toBeDefined()
  })

  it('destroys the pool and rethrows when Redis does not connect', async () => {
    const cause = new Error('connect failed')
    const { drivers, events } = harness({ connect: () => Promise.reject(cause) })

    await expect(createOpenDatastores(drivers)(config, () => undefined)).rejects.toBe(cause)
    expect(events).toEqual(['destroy'])
  })

  it('destroys the pool and rethrows when the Redis driver cannot be loaded', async () => {
    const cause = new Error('cannot load')
    const { drivers, events } = harness({ load: () => Promise.reject(cause) })

    await expect(createOpenDatastores(drivers)(config, () => undefined)).rejects.toBe(cause)
    expect(events).toEqual(['destroy'])
  })

  it('closes Redis and the pool, and reports nothing when both close cleanly', async () => {
    const { drivers, events } = harness()
    const reported: unknown[] = []
    const stores = await createOpenDatastores(drivers)(config, (error) => reported.push(error))

    await stores.close()

    expect(events.sort()).toEqual(['connect', 'destroy', 'disconnect'])
    expect(reported).toEqual([])
  })

  it('closes the pool even when Redis fails to close, and reports the failure', async () => {
    const failure = new Error('already closed')
    const { drivers, events } = harness({ disconnect: () => Promise.reject(failure) })
    const reported: unknown[] = []
    const stores = await createOpenDatastores(drivers)(config, (error) => reported.push(error))

    await expect(stores.close()).resolves.toBeUndefined()

    expect(events).toContain('destroy')
    expect(reported).toEqual([failure])
  })

  it('closes Redis even when the pool fails to close, and reports the failure', async () => {
    const failure = new Error('pool failure')
    const { drivers, events, fake } = harness()
    const reported: unknown[] = []
    const stores = await createOpenDatastores(drivers)(config, (error) => reported.push(error))

    fake.db.destroy = () => Promise.reject(failure)
    await stores.close()

    expect(events).toContain('disconnect')
    expect(reported).toEqual([failure])
  })
})
