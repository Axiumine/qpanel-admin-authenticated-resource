import { describe, expect, it } from 'vitest'

import { describeClient, normalizeIp, USER_AGENT_MAX_LENGTH } from '../../src/http/client.mts'

describe('normalizeIp', () => {
  it.each([
    ['an IPv4 address', '192.168.100.7', '192.168.100.7'],
    ['an IPv6 address', '2001:db8::1', '2001:db8::1'],
    ['an IPv4-mapped IPv6 address', '::ffff:192.168.100.7', '192.168.100.7'],
    ['an upper-case IPv4-mapped IPv6 address', '::FFFF:10.0.0.1', '10.0.0.1'],
    ['an IPv6 address with a zone id', 'fe80::1%eth0', 'fe80::1'],
    ['an IPv6 address with an empty zone id', 'fe80::1%', 'fe80::1'],
    ['an IPv6 loopback', '::1', '::1'],
    ['an IPv4-mapped address written in hex, which is an IPv6 address like any other', '::ffff:7f00:1', '::ffff:7f00:1']
  ])('keeps %s as the address an inet column accepts', (_label, raw, expected) => {
    expect(normalizeIp(raw)).toBe(expected)
  })

  it.each([
    ['an empty string', ''],
    ['text', 'unknown'],
    ['a port', '10.0.0.1:443'],
    ['a mapped prefix on something that is not IPv4', '::ffff:nonsense'],
    ['an IPv4 address with a missing octet', '10.0.0'],
    ['an IPv4 address after seven characters that are not the mapped prefix', 'garbage10.0.0.1']
  ])('answers null for %s', (_label, raw) => {
    expect(normalizeIp(raw)).toBeNull()
  })
})

describe('describeClient', () => {
  it('reads the address and the user agent', () => {
    expect(describeClient('::ffff:10.1.2.3', 'curl/8.0')).toEqual({ ip: '10.1.2.3', userAgent: 'curl/8.0' })
  })

  it('answers null for what is missing', () => {
    expect(describeClient('', '')).toEqual({ ip: null, userAgent: null })
  })

  it('keeps at most USER_AGENT_MAX_LENGTH characters of the user agent', () => {
    const { userAgent } = describeClient('10.0.0.1', 'x'.repeat(USER_AGENT_MAX_LENGTH + 100))

    expect(userAgent).toBe('x'.repeat(USER_AGENT_MAX_LENGTH))
    expect(USER_AGENT_MAX_LENGTH).toBe(512)
  })
})
