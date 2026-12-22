import { describe, expect, it } from 'vitest'

import {
  ConfigError,
  DEFAULT_HOST,
  DEFAULT_PLATFORM_NAME,
  DEFAULT_PORT,
  readConfig,
  readReminderConfig,
  REQUIRED_ENV
} from '../../src/config.mts'
import { mailEnv, validEnv } from '../support/config.mts'
import { TEST_SIGNING_KEY, TEST_VERIFY_KEY } from '../support/sessionKeys.mts'

describe('readConfig', () => {
  it('reads a complete environment', () => {
    expect(readConfig(validEnv({ PORT: '4143' }))).toEqual({
      port: 4143,
      host: '127.0.0.1',
      introspection: false,
      trustProxy: false,
      redisKey: 'qpanel_dev:',
      sessionVerifyKey: TEST_VERIFY_KEY,
      databaseUrl: validEnv()['DATABASE_URL'],
      masterKeyPath: '/nonexistent/qpanel-master.key',
      mail: undefined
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

  // Introspection lists every operation and type: on for development and the tests, off for every other value and for none.
  it.each([
    ['development', true],
    ['test', true],
    ['production', false],
    ['staging', false],
    ['Production', false],
    ['TEST', false],
    ['', false],
    [undefined, false]
  ])('has introspection for NODE_ENV=%j: %s', (value, expected) => {
    expect(readConfig(validEnv({ NODE_ENV: value })).introspection).toBe(expected)
  })

  it('listens on the loopback address unless HOST says otherwise', () => {
    expect(DEFAULT_HOST).toBe('127.0.0.1')
    expect(readConfig(validEnv()).host).toBe('127.0.0.1')
    expect(readConfig(validEnv({ HOST: '' })).host).toBe('127.0.0.1')
    expect(readConfig(validEnv({ HOST: '192.0.2.10' })).host).toBe('192.0.2.10')
    expect(readConfig(validEnv({ HOST: '::1' })).host).toBe('::1')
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

  // ADR-053: this service reads sessions with the public key and holds nothing that signs. The key is plain text; the signing one is not
  // asked for, not kept and not echoed, so a compromise of this service cannot write a session.
  it('requires the public session key, and no signing key', () => {
    expect(REQUIRED_ENV).toContain('SESSION_VERIFY_KEY')
    expect(REQUIRED_ENV).not.toContain('SESSION_SIGNING_KEY')
    expect(readConfig(validEnv()).sessionVerifyKey).toBe(TEST_VERIFY_KEY)
  })

  it('ignores a SESSION_SIGNING_KEY in the environment: it is not read, kept or echoed', () => {
    const withKey = readConfig(validEnv({ SESSION_SIGNING_KEY: TEST_SIGNING_KEY }))

    expect(withKey).toEqual(readConfig(validEnv()))
    expect(Object.keys(withKey)).not.toContain('sessionSigningKey')
    expect(JSON.stringify(withKey)).not.toContain(TEST_SIGNING_KEY)
  })

  it('does not need a signing key to start, and names only SESSION_VERIFY_KEY when it is the one missing', () => {
    expect(() => readConfig(validEnv({ SESSION_VERIFY_KEY: undefined, SESSION_SIGNING_KEY: TEST_SIGNING_KEY }))).toThrow(
      new ConfigError('Missing environment variables: SESSION_VERIFY_KEY')
    )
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

describe('readConfig: mail', () => {
  const mail = (overrides: Record<string, string | undefined> = {}) => readConfig(validEnv(mailEnv(overrides))).mail

  it('is optional: with no mail variable the service has no mail settings', () => {
    expect(readConfig(validEnv()).mail).toBeUndefined()
  })

  it.each([['SOCKETLABS_SERVER_ID'], ['SOCKETLABS_SERVER_APIKEY'], ['EMAIL_FROM']])(
    'has no mail settings when %s is missing or empty, and says nothing else is wrong',
    (name) => {
      expect(mail({ [name]: undefined })).toBeUndefined()
      expect(mail({ [name]: '' })).toBeUndefined()
    }
  )

  it('reads the settings of a server that can send mail', () => {
    expect(mail()).toEqual({
      serverId: 12345,
      apiKey: 'x-made-up-socketlabs-api-key',
      from: 'noreply@example.test',
      platformName: 'Made-up Panel',
      appOrigin: 'https://panel.example.test'
    })
  })

  it('writes the sender in the normal form of an email address', () => {
    expect(mail({ EMAIL_FROM: ' NoReply@Example.TEST ' })?.from).toBe('noreply@example.test')
  })

  it('names the product qPanel when PLATFORM_NAME is missing or empty', () => {
    expect(DEFAULT_PLATFORM_NAME).toBe('qPanel')
    expect(mail({ PLATFORM_NAME: undefined })?.platformName).toBe('qPanel')
    expect(mail({ PLATFORM_NAME: '' })?.platformName).toBe('qPanel')
  })

  it.each([
    ['an origin', 'https://panel.example.test', 'https://panel.example.test'],
    ['an origin with a trailing slash', 'https://panel.example.test/', 'https://panel.example.test'],
    ['a URL with a path and a query', 'https://panel.example.test/app/?x=1#top', 'https://panel.example.test'],
    ['a plain http URL with a port', 'http://127.0.0.1:3141', 'http://127.0.0.1:3141']
  ])('builds the confirmation link on the origin of APP_DOMAIN: %s', (_label, value, expected) => {
    expect(mail({ APP_DOMAIN: value })?.appOrigin).toBe(expected)
  })

  it.each([
    ['one', '1', 1],
    ['an ordinary id', '12345', 12345],
    ['the highest safe integer', '9007199254740991', 9007199254740991]
  ])('accepts a SocketLabs server id of %s', (_label, value, expected) => {
    expect(mail({ SOCKETLABS_SERVER_ID: value })?.serverId).toBe(expected)
  })

  it.each([
    ['zero', '0'],
    ['a negative number', '-1'],
    ['a fraction', '12.5'],
    ['text', 'abc'],
    ['a leading zero', '012'],
    ['an exponent', '1e3'],
    ['a leading space', ' 5'],
    ['a number past the safe integers', '9007199254740992'],
    ['a number far past them', '9007199254740993']
  ])('refuses a SocketLabs server id that is %s, and names the variable', (_label, value) => {
    expect(() => mail({ SOCKETLABS_SERVER_ID: value })).toThrow(
      new ConfigError('Not a SocketLabs server id: SOCKETLABS_SERVER_ID')
    )
  })

  it('refuses a sender that is not an email address, and names the variable', () => {
    expect(() => mail({ EMAIL_FROM: 'not an address' })).toThrow(new ConfigError('Not an email address: EMAIL_FROM'))
  })

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['not a URL', 'panel.example.test'],
    ['an ftp URL', 'ftp://panel.example.test'],
    ['a javascript URL', 'javascript:alert(1)']
  ])('refuses an APP_DOMAIN that is %s once mail is set up, and names the variable', (_label, value) => {
    expect(() => mail({ APP_DOMAIN: value })).toThrow(new ConfigError('Not an http or https URL: APP_DOMAIN'))
  })

  it('does not look at APP_DOMAIN while mail is not set up', () => {
    expect(readConfig(validEnv(mailEnv({ SOCKETLABS_SERVER_APIKEY: '', APP_DOMAIN: 'nonsense' }))).mail).toBeUndefined()
  })

  it('never puts the API key or another value in an error message', () => {
    for (const overrides of [
      { SOCKETLABS_SERVER_ID: 'x-secret-looking-id' },
      { EMAIL_FROM: 'secret-looking-sender' },
      { APP_DOMAIN: 'secret-looking-url' }
    ]) {
      const message = (() => {
        try {
          mail(overrides)
          return ''
        } catch (error) {
          return (error as Error).message
        }
      })()

      expect(message).not.toBe('')
      expect(message).not.toContain('secret-looking')
      expect(message).not.toContain('x-made-up-socketlabs-api-key')
    }
  })
})

describe('readReminderConfig', () => {
  it('needs the database and mail, and nothing else of the service', () => {
    expect(readReminderConfig({ DATABASE_URL: 'postgresql://x', ...mailEnv() })).toStrictEqual({
      databaseUrl: 'postgresql://x',
      mail: {
        serverId: 12_345,
        apiKey: 'x-made-up-socketlabs-api-key',
        from: 'noreply@example.test',
        platformName: 'Made-up Panel',
        appOrigin: 'https://panel.example.test'
      }
    })
  })

  it.each([undefined, ''])('refuses a database URL that is %j', (value) => {
    expect(() => readReminderConfig({ DATABASE_URL: value, ...mailEnv() })).toThrow(
      new ConfigError('Missing environment variables: DATABASE_URL')
    )
  })

  it('refuses to run without mail', () => {
    expect(() => readReminderConfig({ DATABASE_URL: 'postgresql://x' })).toThrow(
      new ConfigError('Mail is not set up: SOCKETLABS_SERVER_ID, SOCKETLABS_SERVER_APIKEY and EMAIL_FROM must all be set')
    )
  })
})
