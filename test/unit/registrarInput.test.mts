import { describe, expect, it } from 'vitest'

import {
  readRegistrarCreate,
  readRegistrarName,
  readRegistrarUpdate,
  readWebsiteUrl,
  REGISTRAR_NAME_MAX,
  REGISTRAR_WEBSITE_URL_MAX
} from '../../src/modules/registrar/input.mts'
import { toRegistrar } from '../../src/modules/registrar/model.mts'

const BAD_USER_INPUT = expect.objectContaining({ code: 'BAD_USER_INPUT' }) as unknown

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(8, 3)])
const ICON = { mime: 'image/png', base64: PNG.toString('base64') }

describe('readRegistrarName', () => {
  it('trims, and takes 1 to 100 characters', () => {
    expect(REGISTRAR_NAME_MAX).toBe(100)
    expect(readRegistrarName('  OVH  ')).toBe('OVH')
    expect(readRegistrarName('x'.repeat(100))).toHaveLength(100)
    expect(() => readRegistrarName('x'.repeat(101))).toThrow(BAD_USER_INPUT)
  })

  it.each([[''], ['   '], [null]])('refuses %j: a registrar has a name', (raw) => {
    expect(() => readRegistrarName(raw)).toThrow(BAD_USER_INPUT)
  })
})

describe('readWebsiteUrl', () => {
  it.each([
    ['https://www.ovh.it/', 'https://www.ovh.it/'],
    ['http://example.test', 'http://example.test'],
    ['  https://example.test/path?q=1#top  ', 'https://example.test/path?q=1#top'],
    ['HTTPS://EXAMPLE.TEST', 'HTTPS://EXAMPLE.TEST'],
    ['https://xn--bcher-kva.example', 'https://xn--bcher-kva.example']
  ])('keeps %j as typed (trimmed)', (raw, expected) => {
    expect(readWebsiteUrl(raw)).toBe(expected)
  })

  it.each([[''], ['   ']])('is null for %j', (raw) => {
    expect(readWebsiteUrl(raw)).toBeNull()
  })

  it.each([
    ['no scheme', 'www.ovh.it'],
    ['javascript:', 'javascript:alert(1)'],
    ['data:', 'data:text/html;base64,PHNjcmlwdD4='],
    ['ftp:', 'ftp://example.test'],
    ['file:', 'file:///etc/passwd'],
    ['mailto:', 'mailto:a@example.test'],
    ['a scheme and nothing else', 'https://'],
    ['text', 'not a url'],
    ['a space in the host', 'https://exa mple.test']
  ])('refuses %s', (_label, raw) => {
    expect(() => readWebsiteUrl(raw)).toThrow(BAD_USER_INPUT)
  })

  it('takes 2048 characters and refuses 2049', () => {
    const url = (length: number) => `https://example.test/${'a'.repeat(length - 'https://example.test/'.length)}`

    expect(REGISTRAR_WEBSITE_URL_MAX).toBe(2048)
    expect(readWebsiteUrl(url(2048))).toHaveLength(2048)
    expect(() => readWebsiteUrl(url(2049))).toThrow(BAD_USER_INPUT)
  })
})

describe('readRegistrarCreate', () => {
  it('answers the name alone when that is all there is', () => {
    expect(readRegistrarCreate({ name: ' OVH ' })).toEqual({ name: 'OVH' })
  })

  it('answers every column of a full input', () => {
    expect(readRegistrarCreate({ name: 'OVH', websiteUrl: ' https://ovh.it ', icon: ICON })).toEqual({
      name: 'OVH',
      websiteUrl: 'https://ovh.it',
      iconMime: 'image/png',
      iconBytes: PNG
    })
  })

  it('answers null columns for null and blank inputs, both icon columns together', () => {
    expect(readRegistrarCreate({ name: 'OVH', websiteUrl: null, icon: null })).toEqual({
      name: 'OVH',
      websiteUrl: null,
      iconMime: null,
      iconBytes: null
    })
    expect(readRegistrarCreate({ name: 'OVH', websiteUrl: '  ' }).websiteUrl).toBeNull()
  })

  it('refuses a blank name, a bad address and a bad icon, each on its own', () => {
    expect(() => readRegistrarCreate({ name: ' ' })).toThrow(BAD_USER_INPUT)
    expect(() => readRegistrarCreate({ name: 'OVH', websiteUrl: 'nope' })).toThrow(BAD_USER_INPUT)
    expect(() => readRegistrarCreate({ name: 'OVH', icon: { mime: 'image/svg+xml', base64: ICON.base64 } })).toThrow(
      BAD_USER_INPUT
    )
  })
})

describe('readRegistrarUpdate', () => {
  it('names nothing when the input names nothing', () => {
    expect(readRegistrarUpdate({})).toEqual({})
  })

  it('names only what the input names', () => {
    expect(readRegistrarUpdate({ name: ' New ' })).toEqual({ name: 'New' })
    expect(readRegistrarUpdate({ websiteUrl: 'https://new.test' })).toEqual({ websiteUrl: 'https://new.test' })
    expect(readRegistrarUpdate({ icon: ICON })).toEqual({ iconMime: 'image/png', iconBytes: PNG })
  })

  it('clears with null, or blank for the address, and the two icon columns go together', () => {
    expect(readRegistrarUpdate({ websiteUrl: null })).toEqual({ websiteUrl: null })
    expect(readRegistrarUpdate({ websiteUrl: '   ' })).toEqual({ websiteUrl: null })
    expect(readRegistrarUpdate({ icon: null })).toEqual({ iconMime: null, iconBytes: null })
  })

  it('refuses a null or blank name, because the name is required', () => {
    expect(() => readRegistrarUpdate({ name: null })).toThrow(BAD_USER_INPUT)
    expect(() => readRegistrarUpdate({ name: '  ' })).toThrow(BAD_USER_INPUT)
  })

  it('refuses a bad address and a bad icon', () => {
    expect(() => readRegistrarUpdate({ websiteUrl: 'javascript:alert(1)' })).toThrow(BAD_USER_INPUT)
    expect(() => readRegistrarUpdate({ icon: { mime: 'image/png', base64: 'not base64!' } })).toThrow(BAD_USER_INPUT)
  })
})

describe('toRegistrar', () => {
  const created = new Date('2026-11-28T10:00:00.123Z')
  const updated = new Date('2026-11-28T11:30:00.456Z')
  const row = {
    id: '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000',
    name: 'OVH',
    websiteUrl: 'https://ovh.it',
    iconMime: 'image/png',
    iconBytes: Buffer.from([1, 2, 3]),
    createdAt: created,
    updatedAt: updated
  }

  it('answers the row as GraphQL shows it: ISO dates and the icon as a data URL', () => {
    expect(toRegistrar(row)).toEqual({
      id: '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000',
      name: 'OVH',
      websiteUrl: 'https://ovh.it',
      iconDataUrl: 'data:image/png;base64,AQID',
      createdAt: '2026-11-28T10:00:00.123Z',
      updatedAt: '2026-11-28T11:30:00.456Z'
    })
  })

  it('has no icon when the row has none, and keeps a missing address null', () => {
    expect(toRegistrar({ ...row, websiteUrl: null, iconMime: null, iconBytes: null })).toMatchObject({
      websiteUrl: null,
      iconDataUrl: null
    })
  })

  it('has no icon when only one of the two icon columns is set (the table forbids it, the mapping does not trust it)', () => {
    expect(toRegistrar({ ...row, iconBytes: null }).iconDataUrl).toBeNull()
    expect(toRegistrar({ ...row, iconMime: null }).iconDataUrl).toBeNull()
  })
})
