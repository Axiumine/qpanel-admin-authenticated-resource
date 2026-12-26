import { describe, expect, it } from 'vitest'

import {
  DATACENTER_PROVIDER_NAME_MAX,
  DATACENTER_PROVIDER_USERNAME_MAX,
  readColor,
  readDatacenterProviderCreate,
  readDatacenterProviderUpdate,
  readProviderName
} from '../../src/modules/datacenterProvider/input.mts'
import { toDatacenterProvider } from '../../src/modules/datacenterProvider/model.mts'
import { pngBytes } from '../support/gql.mts'

const BAD_USER_INPUT = expect.objectContaining({ code: 'BAD_USER_INPUT' }) as unknown
const PNG = pngBytes()
const LOGO = { mime: 'image/png', base64: PNG.toString('base64') }

describe('readProviderName', () => {
  it('trims, and takes 1 to 100 characters', () => {
    expect(DATACENTER_PROVIDER_NAME_MAX).toBe(100)
    expect(readProviderName('  Hetzner  ')).toBe('Hetzner')
    expect(readProviderName('x'.repeat(100))).toHaveLength(100)
    expect(() => readProviderName('x'.repeat(101))).toThrow(BAD_USER_INPUT)
  })

  it.each([[''], ['   '], [null], ['a\u0000b']])('refuses %j: a provider has a name', (raw) => {
    expect(() => readProviderName(raw)).toThrow(BAD_USER_INPUT)
  })
})

describe('readColor', () => {
  it('takes #rrggbb in either case, trimmed, in lower case, and no value for a blank one', () => {
    expect(readColor(' #1A2b3C ')).toBe('#1a2b3c')
    expect(readColor('#000000')).toBe('#000000')
    expect(readColor('  ')).toBeNull()
  })

  it.each([['red'], ['#fff'], ['000000'], ['#0000000'], ['#00000g'], ['x#000000']])('refuses %j', (raw) => {
    expect(() => readColor(raw)).toThrow(BAD_USER_INPUT)
  })
})

describe('the logo and the colour of a provider', () => {
  it('are written as two columns and one, and cleared with null', () => {
    expect(readDatacenterProviderCreate({ name: 'OVH', logo: LOGO, color: '#FF0000' }).values).toStrictEqual({
      name: 'OVH',
      logoMime: 'image/png',
      logoBytes: PNG,
      color: '#ff0000'
    })
    expect(readDatacenterProviderUpdate({ logo: null, color: null }).values).toStrictEqual({
      logoMime: null,
      logoBytes: null,
      color: null
    })
  })

  it('refuses a logo that is not the picture it says it is', () => {
    expect(() => readDatacenterProviderUpdate({ logo: { mime: 'image/png', base64: 'aGVsbG8=' } })).toThrow(BAD_USER_INPUT)
  })
})

describe('readDatacenterProviderCreate', () => {
  it('takes a name alone: no column it does not name, and no password', () => {
    expect(readDatacenterProviderCreate({ name: ' OVH ' })).toStrictEqual({ values: { name: 'OVH' }, password: undefined })
  })

  it('trims the website and the user name, and keeps the password as typed', () => {
    expect(
      readDatacenterProviderCreate({
        name: 'OVH',
        websiteUrl: ' https://ovh.example ',
        username: ' ada ',
        password: ' made up '
      })
    ).toStrictEqual({
      values: { name: 'OVH', websiteUrl: 'https://ovh.example', username: 'ada' },
      password: ' made up '
    })
  })

  it('has no value for null or a blank text, and no password for a null one', () => {
    expect(readDatacenterProviderCreate({ name: 'OVH', websiteUrl: null, username: '  ', password: null })).toStrictEqual({
      values: { name: 'OVH', websiteUrl: null, username: null },
      password: undefined
    })
  })

  it.each([
    ['an address that is not http', { websiteUrl: 'javascript:alert(1)' }],
    ['an address with a password in it', { websiteUrl: 'https://ada:made-up@ovh.example' }],
    ['a user name over 128 characters', { username: 'u'.repeat(129) }],
    ['an empty password', { password: '' }]
  ])('refuses %s', (_label, fields) => {
    expect(DATACENTER_PROVIDER_USERNAME_MAX).toBe(128)
    expect(() => readDatacenterProviderCreate({ name: 'OVH', ...fields })).toThrow(BAD_USER_INPUT)
  })
})

describe('readDatacenterProviderUpdate', () => {
  it('writes only what the input names', () => {
    expect(readDatacenterProviderUpdate({})).toStrictEqual({ values: {}, password: undefined })
    expect(readDatacenterProviderUpdate({ name: ' B ' })).toStrictEqual({ values: { name: 'B' }, password: undefined })
    expect(readDatacenterProviderUpdate({ username: 'u', password: 'made up' })).toStrictEqual({
      values: { username: 'u' },
      password: 'made up'
    })
  })

  it('clears the website, the user name and the password with null, and never the name', () => {
    expect(readDatacenterProviderUpdate({ websiteUrl: null, username: null, password: null })).toStrictEqual({
      values: { websiteUrl: null, username: null },
      password: null
    })
    expect(() => readDatacenterProviderUpdate({ name: null })).toThrow(BAD_USER_INPUT)
    expect(() => readDatacenterProviderUpdate({ password: '' })).toThrow(BAD_USER_INPUT)
  })
})

describe('toDatacenterProvider', () => {
  const row = {
    id: 'i',
    name: 'n',
    websiteUrl: null,
    username: null,
    idSecret: null,
    logoMime: null,
    logoBytes: null,
    color: null,
    createdAt: new Date('2026-11-28T10:00:00.123Z'),
    updatedAt: new Date('2026-11-28T11:30:00.456Z')
  }

  it('says whether there is a password and which secret it is, and answers the timestamps as ISO text', () => {
    expect(toDatacenterProvider(row)).toStrictEqual({
      id: 'i',
      name: 'n',
      websiteUrl: null,
      username: null,
      hasPassword: false,
      secretId: null,
      logoDataUrl: null,
      color: null,
      createdAt: '2026-11-28T10:00:00.123Z',
      updatedAt: '2026-11-28T11:30:00.456Z'
    })
    expect(toDatacenterProvider({ ...row, idSecret: 's' })).toMatchObject({ hasPassword: true, secretId: 's' })
    expect(toDatacenterProvider({ ...row, logoMime: 'image/png', logoBytes: PNG, color: '#ff0000' })).toMatchObject({
      logoDataUrl: `data:image/png;base64,${PNG.toString('base64')}`,
      color: '#ff0000'
    })
  })

  it('answers no logo unless the row holds both its type and its bytes', () => {
    expect(toDatacenterProvider({ ...row, logoMime: 'image/png' })).toMatchObject({ logoDataUrl: null })
    expect(toDatacenterProvider({ ...row, logoBytes: PNG })).toMatchObject({ logoDataUrl: null })
  })
})
