import { describe, expect, it } from 'vitest'

import { ConfigError, DEFAULT_PORT, readConfig, REQUIRED_ENV } from '../../src/config.mts'
import { validEnv } from '../support/config.mts'

describe('readConfig', () => {
  it('reads a complete environment', () => {
    expect(readConfig(validEnv({ PORT: '4143' }))).toEqual({
      port: 4143,
      production: false,
      trustProxy: false,
      redisKey: 'qpanel_dev:',
      databaseUrl: validEnv()['DATABASE_URL'],
      masterKeyPath: '/nonexistent/qpanel-master.key'
    })
  })

  it('defaults the port to 4143 when PORT is absent or empty', () => {
    expect(DEFAULT_PORT).toBe(4143)
    expect(readConfig(validEnv()).port).toBe(4143)
    expect(readConfig(validEnv({ PORT: '' })).port).toBe(4143)
  })

  it.each([
    ['zero, for an ephemeral port', '0', 0],
    ['the highest port', '65535', 65535]
  ])('accepts a PORT of %s', (_label, value, expected) => {
    expect(readConfig(validEnv({ PORT: value })).port).toBe(expected)
  })

  it.each([['65536'], ['-1'], ['1.5'], ['08080'], ['1e3'], ['0x50'], [' 80'], ['http'], ['80 ']])('refuses PORT %j', (value) => {
    expect(() => readConfig(validEnv({ PORT: value }))).toThrow(new ConfigError('Not a port number: PORT'))
  })

  it('flags production only for NODE_ENV=production', () => {
    expect(readConfig(validEnv({ NODE_ENV: 'production' })).production).toBe(true)
    expect(readConfig(validEnv({ NODE_ENV: 'development' })).production).toBe(false)
    expect(readConfig(validEnv({ NODE_ENV: 'test' })).production).toBe(false)
  })

  it('trusts the proxy only for TRUST_PROXY=1', () => {
    expect(readConfig(validEnv({ TRUST_PROXY: '1' })).trustProxy).toBe(true)
    expect(readConfig(validEnv({ TRUST_PROXY: 'true' })).trustProxy).toBe(false)
    expect(readConfig(validEnv({ TRUST_PROXY: '0' })).trustProxy).toBe(false)
  })

  it.each(REQUIRED_ENV.map((name) => [name]))('refuses a missing %s and names it', (name) => {
    expect(() => readConfig(validEnv({ [name]: undefined }))).toThrow(new ConfigError(`Missing environment variables: ${name}`))
    expect(() => readConfig(validEnv({ [name]: '' }))).toThrow(new ConfigError(`Missing environment variables: ${name}`))
  })

  it('names every missing variable at once, in the order of the list', () => {
    expect(() => readConfig({})).toThrow(new ConfigError(`Missing environment variables: ${REQUIRED_ENV.join(', ')}`))
  })

  it('requires a cluster', () => {
    expect(() => readConfig(validEnv({ REDIS_IS_CLUSTER: '0' }))).toThrow(
      new ConfigError('REDIS_IS_CLUSTER must be 1: qPanel talks to a Redis cluster')
    )
    expect(() => readConfig(validEnv({ REDIS_IS_CLUSTER: 'true' }))).toThrow(ConfigError)
  })

  it('accepts the lowest and the highest Redis port', () => {
    expect(() => readConfig(validEnv({ REDIS_DB1_PORT: '1', REDIS_DB2_PORT: '65535' }))).not.toThrow()
  })

  it('names the Redis ports that are not ports, all of them', () => {
    expect(() => readConfig(validEnv({ REDIS_DB1_PORT: '0', REDIS_DB3_PORT: 'six' }))).toThrow(
      new ConfigError('Not a port number: REDIS_DB1_PORT, REDIS_DB3_PORT')
    )
    expect(() => readConfig(validEnv({ REDIS_DB2_PORT: '65536' }))).toThrow(new ConfigError('Not a port number: REDIS_DB2_PORT'))
  })

  it('refuses a REDIS_KEY of the wrong shape without echoing it', () => {
    expect(() => readConfig(validEnv({ REDIS_KEY: 'qpanel_dev' }))).toThrow(/REDIS_KEY must be qpanel_<dev\|staging\|prod>:/)
    expect(() => readConfig(validEnv({ REDIS_KEY: 'other_project:' }))).toThrow(/REDIS_KEY must be/)
  })

  it('never puts a value in an error message', () => {
    const attempts = [
      () => readConfig(validEnv({ REDIS_DB1_PORT: 'secret-looking-port' })),
      () => readConfig(validEnv({ PORT: 'secret-looking-port' })),
      () => readConfig(validEnv({ REDIS_KEY: 'secret-looking-key' })),
      () => readConfig(validEnv({ REDIS_PASSWORD: '', REDIS_IS_CLUSTER: 'secret-looking-flag' }))
    ]

    for (const attempt of attempts) {
      const message = (() => {
        try {
          attempt()
          return ''
        } catch (error) {
          return (error as Error).message
        }
      })()

      expect(message).not.toBe('')
      expect(message).not.toContain('secret-looking')
      expect(message).not.toContain('x-made-up-redis-password')
      expect(message).not.toContain('x-made-up-db-password')
    }
  })

  it('reads process.env when it is given no environment', () => {
    // The real environment of the test run: it may be complete or not, but it never leaks a value either way.
    try {
      readConfig()
    } catch (error) {
      expect((error as Error).message).not.toMatch(/made-up/)
    }
  })

  it('is a ConfigError, with its name', () => {
    const error = new ConfigError('x')

    expect(error).toBeInstanceOf(Error)
    expect(error.name).toBe('ConfigError')
  })
})
