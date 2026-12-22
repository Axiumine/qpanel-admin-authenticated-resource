import type { InfisicalFetch } from '@axiumine/qpanel-common/config/infisical'
import { describe, expect, it, vi } from 'vitest'

import { readConfig } from '../../src/config.mts'
import { INFISICAL_NAMES, INFISICAL_SECRET_PATHS, loadFromInfisical, REMINDER_INFISICAL_NAMES } from '../../src/infisical.mts'
import { TEST_VERIFY_KEY } from '../support/sessionKeys.mts'

// Every value below is made up, and no test reaches an Infisical.

const SETTINGS = {
  INFISICAL_URL: 'https://vault.invalid',
  INFISICAL_CLIENT_ID: 'identity',
  INFISICAL_CLIENT_SECRET: 'made-up identity password',
  INFISICAL_PROJECT_ID: 'project',
  INFISICAL_ENVIRONMENT: 'dev'
}

/** Everything the service needs, and four names it must never be given. */
const FOLDER = {
  REDIS_IS_CLUSTER: '1',
  REDIS_DB1_HOST: 'redis1.invalid',
  REDIS_DB1_PORT: '6379',
  REDIS_DB2_HOST: 'redis2.invalid',
  REDIS_DB2_PORT: '6379',
  REDIS_DB3_HOST: 'redis3.invalid',
  REDIS_DB3_PORT: '6379',
  REDIS_USERNAME: 'qpanel_dev',
  REDIS_PASSWORD: 'placeholder',
  REDIS_KEY: 'qpanel_dev:',
  SESSION_VERIFY_KEY: TEST_VERIFY_KEY,
  DATABASE_URL: 'postgres://db.invalid:5432/qpanel_dev',
  QPANEL_MASTER_KEY_PATH: '/nowhere/master-key.json',
  PORT: '4143',
  KEYGRIP_KEK: 'never given',
  SESSION_SIGNING_KEY: 'never given',
  DATABASE_MIGRATOR_URL: 'never given',
  NODE_ENV: 'never given'
}

function answer(body: unknown, status = 200): ReturnType<InfisicalFetch> {
  return Promise.resolve({ ok: status === 200, status, json: () => Promise.resolve(body) })
}

/** A made-up instance whose every folder holds `FOLDER`. */
function instance() {
  const folders: (string | null)[] = []
  const fetch: InfisicalFetch = (url, init) => {
    if (init.method === 'POST') return answer({ accessToken: 'made-up token' })

    folders.push(new URL(url).searchParams.get('secretPath'))

    return answer({ secrets: Object.entries(FOLDER).map(([secretKey, secretValue]) => ({ secretKey, secretValue })) })
  }

  return { fetch, folders }
}

describe('what the service takes from Infisical', () => {
  it('is these variables, from these folders', () => {
    expect(INFISICAL_NAMES).toEqual([
      'REDIS_IS_CLUSTER',
      'REDIS_DB1_HOST',
      'REDIS_DB1_PORT',
      'REDIS_DB2_HOST',
      'REDIS_DB2_PORT',
      'REDIS_DB3_HOST',
      'REDIS_DB3_PORT',
      'REDIS_USERNAME',
      'REDIS_PASSWORD',
      'REDIS_KEY',
      'SESSION_VERIFY_KEY',
      'DATABASE_URL',
      'QPANEL_MASTER_KEY_PATH',
      'REDIS_TLS',
      'PORT',
      'TRUST_PROXY',
      'DSN',
      'SOCKETLABS_SERVER_ID',
      'SOCKETLABS_SERVER_APIKEY',
      'EMAIL_FROM',
      'APP_DOMAIN',
      'PLATFORM_NAME'
    ])
    expect(INFISICAL_SECRET_PATHS).toEqual(['/shared', '/qpanel-admin-authenticated-resource'])
  })
})

describe('loadFromInfisical', () => {
  it('gives a process that holds only the settings a complete configuration, and says what it set', async () => {
    const env: NodeJS.ProcessEnv = { ...SETTINGS }
    const vault = instance()
    const print = vi.fn()

    await loadFromInfisical(env, vault.fetch, print)

    expect(readConfig(env).port).toBe(4143)
    expect(vault.folders).toEqual(['/shared', '/qpanel-admin-authenticated-resource'])
    expect(print.mock.calls).toEqual([
      [
        'Infisical: loaded REDIS_IS_CLUSTER, REDIS_DB1_HOST, REDIS_DB1_PORT, REDIS_DB2_HOST, REDIS_DB2_PORT, ' +
          'REDIS_DB3_HOST, REDIS_DB3_PORT, REDIS_USERNAME, REDIS_PASSWORD, REDIS_KEY, SESSION_VERIFY_KEY, ' +
          'DATABASE_URL, QPANEL_MASTER_KEY_PATH, PORT; already set, left as they are: none'
      ]
    ])
  })

  it('puts nothing the service does not read into the environment', async () => {
    const env: NodeJS.ProcessEnv = { ...SETTINGS }

    await loadFromInfisical(env, instance().fetch, vi.fn())

    expect([env['KEYGRIP_KEK'], env['SESSION_SIGNING_KEY'], env['DATABASE_MIGRATOR_URL'], env['NODE_ENV']]).toEqual([
      undefined,
      undefined,
      undefined,
      undefined
    ])
  })

  it('does nothing and says nothing without the settings', async () => {
    const env: NodeJS.ProcessEnv = {}
    const fetch = vi.fn<InfisicalFetch>()
    const print = vi.fn()

    await loadFromInfisical(env, fetch, print)

    expect(env).toEqual({})
    expect(fetch).not.toHaveBeenCalled()
    expect(print).not.toHaveBeenCalled()
  })

  it('rejects when Infisical refuses, so that the service does not start', async () => {
    const print = vi.fn()

    await expect(loadFromInfisical({ ...SETTINGS }, () => answer({}, 401), print)).rejects.toThrow(
      'Infisical refused the login: HTTP 401'
    )
    expect(print).not.toHaveBeenCalled()
  })
})

describe('what the domain reminder takes from Infisical', () => {
  it('is the database, mail and Sentry settings, and no other of the service', async () => {
    expect(REMINDER_INFISICAL_NAMES).toStrictEqual([
      'DATABASE_URL',
      'DSN',
      'SOCKETLABS_SERVER_ID',
      'SOCKETLABS_SERVER_APIKEY',
      'EMAIL_FROM',
      'APP_DOMAIN',
      'PLATFORM_NAME'
    ])

    const env: NodeJS.ProcessEnv = { ...SETTINGS }

    await loadFromInfisical(env, instance().fetch, () => {}, REMINDER_INFISICAL_NAMES)

    expect(env['DATABASE_URL']).toBe(FOLDER.DATABASE_URL)
    expect(env['REDIS_PASSWORD']).toBeUndefined()
    expect(env['QPANEL_MASTER_KEY_PATH']).toBeUndefined()
  })
})
