import { InfisicalError } from '@thedoctorweb_agency/qpanel-common/config/infisical'
import { DatabaseConfigError } from '@thedoctorweb_agency/qpanel-common/db/createDatabase'
import { KeygripError, SessionInputError } from '@thedoctorweb_agency/qpanel-common/session/errors'
import { describe, expect, it } from 'vitest'

import { BOOT_MESSAGES, BootError, describeBootFailure } from '../../src/boot.mts'
import { ConfigError } from '../../src/config.mts'

describe('BootError', () => {
  it('carries its code and the one fixed message the code owns', () => {
    const error = new BootError('MASTER_KEY_UNREADABLE')

    expect(error).toBeInstanceOf(Error)
    expect(error.name).toBe('BootError')
    expect(error.code).toBe('MASTER_KEY_UNREADABLE')
    expect(error.message).toBe(BOOT_MESSAGES.MASTER_KEY_UNREADABLE)
    expect(error.message).toMatch(/QPANEL_MASTER_KEY_PATH/)
  })
})

describe('describeBootFailure', () => {
  it.each([
    ['a BootError', new BootError('MASTER_KEY_UNREADABLE')],
    ['a ConfigError', new ConfigError('Missing environment variables: DATABASE_URL')],
    ['a SessionInputError', new SessionInputError('REDIS_KEY must be qpanel_<dev|staging|prod>:')],
    ['a KeygripError', new KeygripError('KEYGRIP_RECORD_MISSING')],
    ['a DatabaseConfigError', new DatabaseConfigError('DATABASE_URL is not a PostgreSQL connection string')],
    ['an InfisicalError', new InfisicalError('Infisical refused the login: HTTP 401')]
  ])('prints the fixed message of %s as it is', (_label, error) => {
    expect(describeBootFailure(error)).toBe(error.message)
  })

  it('reduces any other error to its name and code, never its message', () => {
    const error = Object.assign(new Error('connect ECONNREFUSED 192.168.100.201:6379 as qpanel_dev'), { code: 'ECONNREFUSED' })

    expect(describeBootFailure(error)).toBe('Startup failed (Error ECONNREFUSED)')
  })

  it('prints the name alone when the error has no code', () => {
    expect(describeBootFailure(new TypeError('password=hunter2'))).toBe('Startup failed (TypeError)')
  })

  it('names the type of something that is not an Error', () => {
    expect(describeBootFailure('a secret string')).toBe('Startup failed (string)')
    expect(describeBootFailure(undefined)).toBe('Startup failed (undefined)')
  })
})
