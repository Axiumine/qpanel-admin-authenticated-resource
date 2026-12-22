import { describe, expect, it } from 'vitest'

import {
  PORT_MAX,
  readPort,
  readServiceBilling,
  readServiceCreate,
  readServiceFields,
  readServiceHost,
  readServiceName,
  readServiceUpdate,
  SERVICE_HOST_MAX
} from '../../src/modules/service/input.mts'

const BAD_USER_INPUT = expect.objectContaining({ code: 'BAD_USER_INPUT' }) as unknown

describe('readPort', () => {
  it.each([[1], [22], [443], [8080], [65_535]])('accepts %i', (port) => {
    expect(PORT_MAX).toBe(65_535)
    expect(readPort(port)).toBe(port)
  })

  it.each([[0], [-1], [65_536], [100_000]])('refuses %i', (port) => {
    expect(() => readPort(port)).toThrow(BAD_USER_INPUT)
  })
})

describe('readServiceName', () => {
  it('answers the trimmed name, 1 to 100 characters', () => {
    expect(readServiceName('  nginx ')).toBe('nginx')
    expect(readServiceName('x'.repeat(100))).toHaveLength(100)
  })

  it.each([
    ['null', null],
    ['nothing', ''],
    ['blanks', '   '],
    ['101 characters', 'x'.repeat(101)],
    ['a NUL', 'a\u0000b']
  ])('refuses %s', (_label, raw) => {
    expect(() => readServiceName(raw)).toThrow(BAD_USER_INPUT)
  })
})

describe('readServiceBilling', () => {
  it('answers nothing when the input names none of the three', () => {
    expect(readServiceBilling({})).toBeUndefined()
    expect(readServiceBilling({ name: 'x', port: 1, notes: 'n' })).toBeUndefined()
  })

  it('answers the three, validated, when all are set', () => {
    expect(readServiceBilling({ priceCents: 0, invoiceFrequency: 'one_off', paymentTermsDays: 0 })).toEqual({
      priceCents: 0,
      invoiceFrequency: 'one_off',
      paymentTermsDays: 0
    })
    expect(readServiceBilling({ priceCents: 1000, invoiceFrequency: 'monthly', paymentTermsDays: 365 })).toEqual({
      priceCents: 1000,
      invoiceFrequency: 'monthly',
      paymentTermsDays: 365
    })
  })

  it.each([
    ['all three null', { priceCents: null, invoiceFrequency: null, paymentTermsDays: null }],
    ['one null, the others absent', { priceCents: null }],
    ['the frequency null, the others absent', { invoiceFrequency: null }],
    ['the terms null, the others absent', { paymentTermsDays: null }]
  ])('clears the group for %s', (_label, input) => {
    expect(readServiceBilling(input)).toEqual({ priceCents: null, invoiceFrequency: null, paymentTermsDays: null })
  })

  it.each([
    ['a price alone', { priceCents: 1000 }],
    ['a frequency alone', { invoiceFrequency: 'monthly' as const }],
    ['terms alone', { paymentTermsDays: 30 }],
    ['a price and a frequency', { priceCents: 1000, invoiceFrequency: 'monthly' as const }],
    ['a price and terms', { priceCents: 1000, paymentTermsDays: 30 }],
    ['a frequency and terms', { invoiceFrequency: 'monthly' as const, paymentTermsDays: 30 }],
    ['a price with a null frequency', { priceCents: 1000, invoiceFrequency: null, paymentTermsDays: 30 }],
    ['a price with null terms', { priceCents: 1000, invoiceFrequency: 'monthly' as const, paymentTermsDays: null }],
    [
      'a null price with a frequency and terms',
      { priceCents: null, invoiceFrequency: 'monthly' as const, paymentTermsDays: 30 }
    ],
    ['a negative price', { priceCents: -1, invoiceFrequency: 'monthly' as const, paymentTermsDays: 30 }],
    ['terms of 366 days', { priceCents: 1, invoiceFrequency: 'monthly' as const, paymentTermsDays: 366 }],
    ['negative terms', { priceCents: 1, invoiceFrequency: 'monthly' as const, paymentTermsDays: -1 }]
  ])('refuses %s', (_label, input) => {
    expect(() => readServiceBilling(input)).toThrow(BAD_USER_INPUT)
  })
})

describe('readServiceFields', () => {
  it('writes only the columns the input names', () => {
    expect(readServiceFields({})).toStrictEqual({})
    expect(readServiceFields({ port: 443 })).toStrictEqual({ port: 443 })
    expect(readServiceFields({ notes: 'n' })).toStrictEqual({ notes: 'n' })
  })

  it('clears the port and the notes with null, and the notes with a blank text', () => {
    expect(readServiceFields({ port: null })).toEqual({ port: null })
    expect(readServiceFields({ notes: null })).toEqual({ notes: null })
    expect(readServiceFields({ notes: '  ' })).toEqual({ notes: null })
  })

  it('validates the port, the notes and the billing group', () => {
    expect(
      readServiceFields({ port: 8080, notes: ' n ', priceCents: 5, invoiceFrequency: 'annual', paymentTermsDays: 60 })
    ).toEqual({ port: 8080, notes: 'n', priceCents: 5, invoiceFrequency: 'annual', paymentTermsDays: 60 })
    expect(() => readServiceFields({ port: 0 })).toThrow(BAD_USER_INPUT)
    expect(() => readServiceFields({ notes: 'x'.repeat(10_001) })).toThrow(BAD_USER_INPUT)
    expect(() => readServiceFields({ priceCents: 5 })).toThrow(BAD_USER_INPUT)
  })
})

describe('readServiceCreate and readServiceUpdate', () => {
  it('create always has the name, and leaves out what it is not given', () => {
    expect(readServiceCreate({ name: ' nginx ' })).toEqual({ name: 'nginx' })
    expect(readServiceCreate({ name: 'redis', port: 6379, notes: null })).toEqual({ name: 'redis', port: 6379, notes: null })
    expect(() => readServiceCreate({ name: ' ' })).toThrow(BAD_USER_INPUT)
  })

  it('update has the name only when the input names it', () => {
    expect(readServiceUpdate({})).toEqual({})
    expect(readServiceUpdate({ name: ' api ', port: null })).toEqual({ name: 'api', port: null })
    expect(() => readServiceUpdate({ name: null })).toThrow(BAD_USER_INPUT)
    expect(() => readServiceUpdate({ name: '' })).toThrow(BAD_USER_INPUT)
  })
})

const SERVER_ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0055'

describe('readServiceHost', () => {
  it('answers the address trimmed and in canonical form, and null for a blank one', () => {
    expect(readServiceHost('  LOCALHOST ')).toBe('localhost')
    expect(readServiceHost(' 10.0.0.1 ')).toBe('10.0.0.1')
    expect(readServiceHost('2001:0DB8:0000:0000:0000:0000:0000:0005')).toBe('2001:db8::5')
    expect(readServiceHost('   ')).toBeNull()
  })

  it('takes the longest address there is, and refuses a longer text', () => {
    const longest = '0000:0000:0000:0000:0000:ffff:255.255.255.255'

    expect(longest).toHaveLength(SERVICE_HOST_MAX)
    expect(readServiceHost(longest)).toBe('::ffff:ffff:ffff')
    expect(() => readServiceHost(`0${longest}`)).toThrow(BAD_USER_INPUT)
  })

  it.each([
    ['a host name', 'db1.example.test'],
    ['a netmask', '10.0.0.1/32'],
    ['a port', '10.0.0.1:80'],
    ['brackets', '[::1]'],
    ['a zone', 'fe80::1%eth0']
  ])('refuses %s', (_label, raw) => {
    expect(() => readServiceHost(raw)).toThrow(BAD_USER_INPUT)
  })
})

describe('the server and the host of a service', () => {
  it('writes only what the input names, the id as it came and the host canonical', () => {
    expect(readServiceFields({ idServer: SERVER_ID })).toStrictEqual({ idServer: SERVER_ID })
    expect(readServiceFields({ host: '::0001' })).toStrictEqual({ host: '::1' })
    expect(readServiceFields({ idServer: SERVER_ID, host: 'Localhost' })).toStrictEqual({
      idServer: SERVER_ID,
      host: 'localhost'
    })
  })

  it('clears each with null, and the host with a blank text', () => {
    expect(readServiceFields({ idServer: null })).toStrictEqual({ idServer: null })
    expect(readServiceFields({ host: null })).toStrictEqual({ host: null })
    expect(readServiceFields({ host: ' ' })).toStrictEqual({ host: null })
    expect(readServiceFields({ idServer: null, host: null })).toStrictEqual({ idServer: null, host: null })
    expect(readServiceFields({ idServer: null, host: '' })).toStrictEqual({ idServer: null, host: null })
  })

  it('refuses a server id that is not one, and a host with a null server', () => {
    expect(() => readServiceFields({ idServer: 'nope' })).toThrow(BAD_USER_INPUT)
    expect(() => readServiceFields({ idServer: null, host: '10.0.0.1' })).toThrow(BAD_USER_INPUT)
  })

  it('create takes a host only with a server', () => {
    expect(readServiceCreate({ name: 'a', idServer: SERVER_ID, host: '10.0.0.1' })).toEqual({
      name: 'a',
      idServer: SERVER_ID,
      host: '10.0.0.1'
    })
    expect(readServiceCreate({ name: 'a', host: null })).toEqual({ name: 'a', host: null })
    expect(readServiceCreate({ name: 'a', host: '' })).toEqual({ name: 'a', host: null })
    expect(readServiceCreate({ name: 'a', idServer: null })).toEqual({ name: 'a', idServer: null })
    expect(() => readServiceCreate({ name: 'a', host: '10.0.0.1' })).toThrow(BAD_USER_INPUT)
    expect(() => readServiceCreate({ name: 'a', idServer: null, host: '10.0.0.1' })).toThrow(BAD_USER_INPUT)
  })

  it('update takes a host with no server named, which the row decides', () => {
    expect(readServiceUpdate({ host: '10.0.0.1' })).toEqual({ host: '10.0.0.1' })
  })
})

describe('the address, the version and the repository of a service', () => {
  const GIVEN = {
    url: ' https://app.example.test/login ',
    version: ' 2.4.1 ',
    repositoryUrl: ' git@example.test:acme/app.git '
  }
  const STORED = {
    url: 'https://app.example.test/login',
    version: '2.4.1',
    repositoryUrl: 'git@example.test:acme/app.git'
  }

  it('are written trimmed, on create and on update, and only when the input names them', () => {
    expect(readServiceFields(GIVEN)).toStrictEqual(STORED)
    expect(readServiceCreate({ ...GIVEN, name: 'app' })).toStrictEqual({ ...STORED, name: 'app' })
    expect(readServiceUpdate(GIVEN)).toStrictEqual(STORED)
    expect(readServiceFields({})).toStrictEqual({})
  })

  it.each([
    ['null', null],
    ['a blank text', '   ']
  ])('are cleared with %s', (_what, value) => {
    expect(readServiceFields({ url: value, version: value, repositoryUrl: value })).toStrictEqual({
      url: null,
      version: null,
      repositoryUrl: null
    })
  })

  it.each([
    ['an address that is not http', { url: 'ftp://example.test' }],
    ['an address with a user name', { url: 'https://admin@example.test' }],
    ['a text that is no address', { url: 'not a url' }],
    ['an address over 2048 characters', { url: `https://example.test/${'a'.repeat(2048)}` }],
    ['a version over 100 characters', { version: 'x'.repeat(101) }],
    ['a version with a control character', { version: '1.0\u0007' }],
    ['a repository with a token as its user', { repositoryUrl: 'https://token@example.test/app.git' }],
    ['an ssh repository with a password', { repositoryUrl: 'ssh://git:secret@example.test/app.git' }],
    ['a repository that is not http, ssh or git', { repositoryUrl: 'ftp://example.test/app.git' }]
  ])('refuses %s', (_what, input) => {
    expect(() => readServiceFields(input)).toThrow(BAD_USER_INPUT)
  })

  it('takes what each of them allows at its edge', () => {
    const url = `https://example.test/${'a'.repeat(2048 - 'https://example.test/'.length)}`

    expect(readServiceFields({ url, version: 'x'.repeat(100), repositoryUrl: 'ssh://git@example.test/app.git' })).toStrictEqual({
      url,
      version: 'x'.repeat(100),
      repositoryUrl: 'ssh://git@example.test/app.git'
    })
  })
})
