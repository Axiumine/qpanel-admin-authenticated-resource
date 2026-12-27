import { describe, expect, it } from 'vitest'

import {
  readCreatedOn,
  readServerCreate,
  readServerName,
  readServerUpdate,
  SERVER_ADDRESSES_MAX,
  SERVER_NAME_MAX
} from '../../src/modules/server/input.mts'

const BAD_USER_INPUT = expect.objectContaining({ code: 'BAD_USER_INPUT' }) as unknown

describe('readServerName', () => {
  it('answers the trimmed name, 1 to 100 characters', () => {
    expect(SERVER_NAME_MAX).toBe(100)
    expect(readServerName('  web1 ')).toBe('web1')
    expect(readServerName('x'.repeat(100))).toHaveLength(100)
  })

  it.each([
    ['null', null],
    ['nothing', ''],
    ['blanks', '   '],
    ['101 characters', 'x'.repeat(101)],
    ['a NUL', 'a\u0000b']
  ])('refuses %s', (_label, raw) => {
    expect(() => readServerName(raw)).toThrow(BAD_USER_INPUT)
  })
})

describe('readServerCreate and readServerUpdate', () => {
  it('create always has the name, and leaves out the notes it is not given', () => {
    expect(readServerCreate({ name: ' web1 ' })).toStrictEqual({ name: 'web1' })
    expect(readServerCreate({ name: 'web1', notes: ' rack 3 ' })).toStrictEqual({ name: 'web1', notes: 'rack 3' })
    expect(() => readServerCreate({ name: ' ' })).toThrow(BAD_USER_INPUT)
  })

  it('update writes only what the input names, and clears the notes with null or a blank text', () => {
    expect(readServerUpdate({})).toStrictEqual({})
    expect(readServerUpdate({ name: ' db1 ' })).toStrictEqual({ name: 'db1' })
    expect(readServerUpdate({ notes: null })).toStrictEqual({ notes: null })
    expect(readServerUpdate({ notes: '  ' })).toStrictEqual({ notes: null })
    expect(() => readServerUpdate({ name: null })).toThrow(BAD_USER_INPUT)
    expect(() => readServerUpdate({ notes: 'x'.repeat(10_001) })).toThrow(BAD_USER_INPUT)
  })
})

describe('readCreatedOn', () => {
  it('takes a calendar date, and nothing for none', () => {
    expect(readCreatedOn('2028-02-29')).toBe('2028-02-29')
    expect(readCreatedOn(undefined)).toBeUndefined()
    expect(readCreatedOn(null)).toBeUndefined()
  })

  it.each(['', '2026-02-29', '2026-13-01', '28/11/2026', '2026-11-28T10:00:00Z'])('refuses %j', (raw) => {
    expect(() => readCreatedOn(raw)).toThrow(BAD_USER_INPUT)
  })
})

describe('the address lists of a server', () => {
  const many = (count: number) => Array.from({ length: count }, (_, n) => `10.0.0.${String(n)}`)

  it('are trimmed and canonical, in the order given, each of its family', () => {
    expect(
      readServerCreate({
        name: 'web1',
        publicIpv4: [' 203.0.113.5 ', '203.0.113.4'],
        publicIpv6: ['2001:0DB8:0000::0005'],
        privateIpv4: ['10.0.0.5'],
        privateIpv6: ['FD00::1', '::1'],
        floatingIps: ['2001:DB8::9', '203.0.113.9']
      })
    ).toStrictEqual({
      name: 'web1',
      publicIpv4: ['203.0.113.5', '203.0.113.4'],
      publicIpv6: ['2001:db8::5'],
      privateIpv4: ['10.0.0.5'],
      privateIpv6: ['fd00::1', '::1'],
      floatingIps: ['2001:db8::9', '203.0.113.9']
    })
  })

  it.each([
    ['2001:0DB8:C015:3025::/64', '2001:db8:c015:3025::/64'],
    ['2001:db8::1/1', '2001:db8::1/1'],
    ['2001:db8::1/9', '2001:db8::1/9'],
    ['2001:db8::1/10', '2001:db8::1/10'],
    ['2001:db8::1/99', '2001:db8::1/99'],
    ['2001:db8::1/100', '2001:db8::1/100'],
    ['2001:db8::1/119', '2001:db8::1/119'],
    ['2001:db8::1/127', '2001:db8::1/127'],
    ['2001:db8::1/128', '2001:db8::1']
  ])('take in publicIpv6 a prefix length: %s', (typed, stored) => {
    expect(readServerUpdate({ publicIpv6: [typed] })).toStrictEqual({ publicIpv6: [stored] })
  })

  it('keep an address apart from the network it is written with', () => {
    expect(readServerUpdate({ publicIpv6: ['2001:db8::', '2001:db8::/64'] }).publicIpv6).toStrictEqual([
      '2001:db8::',
      '2001:db8::/64'
    ])
  })

  it.each([
    '2001:db8::/0',
    '2001:db8::/129',
    '2001:db8::/200',
    '2001:db8::/064',
    '2001:db8::/x64',
    '2001:db8::/64x',
    '2001:db8::/',
    '2001:db8::/64/64',
    '10.0.0.0/8',
    '/64'
  ])('refuses in publicIpv6 %j', (address) => {
    expect(() => readServerUpdate({ publicIpv6: [address] })).toThrow(BAD_USER_INPUT)
  })

  it('are emptied by null or [], and left alone when left out', () => {
    expect(readServerUpdate({ publicIpv4: null, privateIpv6: [] })).toStrictEqual({ publicIpv4: [], privateIpv6: [] })
  })

  it('take both families in the floating list', () => {
    expect(readServerUpdate({ floatingIps: ['10.0.0.1', 'fd00::1'] })).toStrictEqual({ floatingIps: ['10.0.0.1', 'fd00::1'] })
    expect(readServerUpdate({ floatingIps: null })).toStrictEqual({ floatingIps: [] })
  })

  it('take 32 addresses and no more', () => {
    expect(SERVER_ADDRESSES_MAX).toBe(32)
    expect(readServerUpdate({ privateIpv4: many(32) }).privateIpv4).toHaveLength(32)
    expect(() => readServerUpdate({ privateIpv4: many(33) })).toThrow(BAD_USER_INPUT)
  })

  it.each([
    ['publicIpv4', ['2001:db8::5']],
    ['publicIpv6', ['10.0.0.1']],
    ['privateIpv4', ['fd00::1']],
    ['privateIpv6', ['192.168.0.1']],
    ['publicIpv4', ['localhost']],
    ['publicIpv6', ['localhost']],
    ['publicIpv4', ['']],
    ['publicIpv4', ['10.0.0.0/8']],
    ['publicIpv4', ['db1.example.test']],
    ['privateIpv6', ['fe80::1%eth0']],
    ['publicIpv6', ['[::1]']],
    ['publicIpv4', ['10.0.0.1', ' 10.0.0.1']],
    ['publicIpv6', ['fd00::1', 'FD00:0::1']],
    ['publicIpv6', ['fd00::1', 'fd00::1/128']],
    ['publicIpv6', ['fd00::/64', 'FD00:0::/64']],
    ['privateIpv6', ['fd00::/64']],
    ['floatingIps', ['2001:db8::/64']],
    ['floatingIps', ['localhost']],
    ['floatingIps', ['10.0.0.0/8']],
    ['floatingIps', ['db1.example.test']],
    ['floatingIps', ['fd00::1', 'FD00::1']]
  ])('refuses as %s %j', (list, addresses) => {
    expect(() => readServerUpdate({ [list]: addresses })).toThrow(BAD_USER_INPUT)
  })
})
