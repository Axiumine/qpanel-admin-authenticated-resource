import { describe, expect, it } from 'vitest'

import {
  APEX_LABEL,
  FQDN_MAX,
  normalizeAddress,
  normalizeDomainName,
  normalizeHost,
  normalizeSubdomainLabel,
  toAsciiSearch,
  toFqdn,
  toUnicodeName
} from '../../src/input/dns.mts'

const label = (length: number, fill = 'a'): string => fill.repeat(length)

/** A name of exactly `length` characters made of valid labels: three of 63, then a label that takes what is left, then `com`. */
function nameOfLength(length: number): string {
  return [label(63, 'a'), label(63, 'b'), label(63, 'c'), label(length - 196, 'd'), 'com'].join('.')
}

describe('normalizeDomainName', () => {
  it.each([
    ['a plain name', 'example.com', 'example.com'],
    ['capitals', 'EXAMPLE.Com', 'example.com'],
    ['digits and hyphens', 'my-site-2.example.co.uk', 'my-site-2.example.co.uk'],
    ['a U-label', 'müller.de', 'xn--mller-kva.de'],
    ['a capital in a U-label', 'MÜLLER.de', 'xn--mller-kva.de'],
    ['an eszett', 'straße.de', 'xn--strae-oqa.de'],
    ['a CJK name', '日本語.jp', 'xn--wgv71a119e.jp'],
    ['a U-label top-level domain', '例え.テスト', 'xn--r8jz45g.xn--zckzah'],
    ['an A-label', 'xn--mller-kva.de', 'xn--mller-kva.de'],
    ['a decomposed letter (e and a combining acute)', 'café.com', 'xn--caf-dma.com'],
    ['a full-width name', 'ＥＸＡＭＰＬＥ.com', 'example.com'],
    ['one final dot', 'example.com.', 'example.com'],
    ['two labels of one character', 'a.b', 'a.b'],
    ['a label of two characters', 'ab.cd', 'ab.cd'],
    ['a label of three characters', 'abc.def', 'abc.def'],
    ['a label of 63 characters', `${label(63)}.com`, `${label(63)}.com`],
    ['a top-level domain with a digit', 'example.c0m', 'example.c0m'],
    ['a label that is all digits, not the last', '123.example.com', '123.example.com'],
    ['a hyphen inside a label', 'a-b.com', 'a-b.com'],
    ['a double hyphen that is not xn--', 'ab--cd.com', 'ab--cd.com'],
    ['a name of 253 characters', nameOfLength(FQDN_MAX), nameOfLength(FQDN_MAX)]
  ])('stores %s as its A-label form', (_label, raw, expected) => {
    expect(normalizeDomainName(raw)).toBe(expected)
  })

  it.each([
    ['one label', 'localhost'],
    ['one label and a dot', 'localhost.'],
    ['an empty label', 'a..com'],
    ['a leading dot', '.example.com'],
    ['two final dots', 'example.com..'],
    ['only dots', '..'],
    ['a leading hyphen', '-a.com'],
    ['a trailing hyphen', 'a-.com'],
    ['a label that is a hyphen', '-.com'],
    ['a label of 64 characters', `${label(64)}.com`],
    ['a label of 64 characters, not the first', `www.${label(64)}.com`],
    ['an underscore', 'a_b.com'],
    ['a space inside', 'a b.com'],
    ['a space around (the caller trims, not this)', ' a.com'],
    ['a percent escape that would be decoded', 'a%41.com'],
    ['a slash', 'a/b.com'],
    ['a path', 'example.com/path'],
    ['a port', 'example.com:80'],
    ['a user', 'user@example.com'],
    ['a query', 'example.com?x'],
    ['a fragment', 'example.com#x'],
    ['an asterisk', '*.example.com'],
    ['a bracketed IPv6 address', '[::1]'],
    ['an IPv4 address', '1.2.3.4'],
    ['an IPv4 address in short form', '127.1'],
    ['a top-level domain of digits', 'example.123'],
    ['a top-level domain of one digit', 'example.1'],
    ['an IPv4 address whose last number has three digits', '1.2.3.255'],
    ['an IPv4 address whose last number has two digits', '10.0.0.42'],
    ['an IPv4 address in hexadecimal form', '0x7f.0.0.1'],
    ['an ideographic full stop', 'example。com'],
    ['a soft hyphen that would be dropped', 'a­b.com'],
    ['a zero-width joiner', 'a‍b.com'],
    ['a name of 254 characters', nameOfLength(FQDN_MAX + 1)],
    ['an A-label that does not decode', 'xn--a.com'],
    ['an A-label with nothing after the prefix', 'xn--.com'],
    ['an A-label in the top-level domain that does not decode', 'example.xn--a'],
    ['nothing', ''],
    ['a letter the conversion refuses (a tatweel)', 'a\u0640b.com'],
    ['an emoji', '😀.com'],
    // The conversion writes these with a character that cannot be typed back: `½` is stored as `1⁄2`, `paraŀlel` as `paral·lel`.
    ['a vulgar fraction, one half', 'a½.com'],
    ['a vulgar fraction, one quarter', '¼.com'],
    ['a vulgar fraction, three quarters', 'example.com¾'],
    ['the first of the Latin-1 fractions', 'a\u00BCb.com'],
    ['the last of the Latin-1 fractions', 'a\u00BEb.com'],
    ['a fraction with a numerator one', 'a\u2150.com'],
    ['a fraction of the Number Forms block, the last', 'a\u215F.com'],
    ['a fraction numerator one, with a slash', 'a\u215Fb.com'],
    ['zero thirds', 'a\u2189.com'],
    ['a capital Catalan l with a middle dot', 'paraĿlel.cat'],
    ['a small Catalan l with a middle dot', 'paraŀlel.cat'],
    ['a Catalan l with a middle dot, in the last label', 'example.caŀ']
  ])('refuses %s', (_label, raw) => {
    expect(normalizeDomainName(raw)).toBeNull()
  })

  // Only the fractions and the Catalan l are refused: their neighbours in the code charts, which the conversion rewrites into a character
  // that can be typed, are stored as before.
  it.each([
    ['a superscript two, just before the fractions', 'a\u00B2.com', 'a2.com'],
    ['a feminine ordinal indicator, a letter, just before them', 'a\u00AAb.com', 'aab.com'],
    ['a small l with a caron, just before the Catalan l', 'a\u013Eb.com', 'xn--ab-lqa.com'],
    ['a capital l with a stroke, just after it', 'a\u0141b.com', 'xn--ab-xqa.com'],
    ['a Roman numeral one, just after the fractions', 'a\u2160b.com', 'aib.com'],
    ['a plain letter l', 'paralel.cat', 'paralel.cat']
  ])('stores %s', (_label, raw, expected) => {
    expect(normalizeDomainName(raw)).toBe(expected)
  })

  it('accepts the top-level domain of an IDN, which is not all digits', () => {
    expect(normalizeDomainName('example.xn--zckzah')).toBe('example.xn--zckzah')
  })

  it.each([
    ['digits after letters', 'example.co1', 'example.co1'],
    ['letters after digits', 'example.1a', 'example.1a'],
    ['digits between letters', 'example.c0m', 'example.c0m'],
    ['letters around digits', 'example.a1b', 'example.a1b'],
    ['digits and a hyphen', 'example.1-1', 'example.1-1']
  ])('accepts a top-level domain with %s, which is not all digits', (_label, raw, expected) => {
    expect(normalizeDomainName(raw)).toBe(expected)
  })
})

describe('normalizeSubdomainLabel', () => {
  it.each([
    ['one label', 'staging', 'staging'],
    ['two labels', 'api.staging', 'api.staging'],
    ['capitals', 'API.Staging', 'api.staging'],
    ['digits and hyphens', 'web-2', 'web-2'],
    ['a label that is all digits, which on its own would be read as an address', '1', '1'],
    ['an IDN label', 'müller', 'xn--mller-kva'],
    ['an IDN label inside', 'api.müller', 'api.xn--mller-kva'],
    ['an A-label', 'xn--mller-kva', 'xn--mller-kva'],
    ['a label of one character', 'a', 'a'],
    ['a label of 63 characters', label(63), label(63)]
  ])('stores %s as its A-label form', (_label, raw, expected) => {
    expect(normalizeSubdomainLabel(raw, 'example.com')).toBe(expected)
  })

  it.each([
    ['nothing', ''],
    ['an empty label', 'a..b'],
    ['a leading dot', '.a'],
    ['a trailing dot', 'a.'],
    ['a leading hyphen', '-a'],
    ['a trailing hyphen', 'a-'],
    ['an underscore', '_dmarc'],
    ['a wildcard', '*'],
    ['a space', 'a b'],
    ['a percent escape', 'a%41'],
    ['a slash', 'a/b'],
    ['a label of 64 characters', label(64)],
    ['an A-label that does not decode', 'xn--a'],
    ['an emoji', '😀'],
    ['a vulgar fraction', 'a½'],
    ['a vulgar fraction in the second label', 'api.¾'],
    ['a fraction of the Number Forms block', 'a\u2153b'],
    ['zero thirds', 'a\u2189'],
    ['a capital Catalan l with a middle dot', 'paraĿlel'],
    ['a small Catalan l with a middle dot', 'api.paraŀlel']
  ])('refuses %s', (_label, raw) => {
    expect(normalizeSubdomainLabel(raw, 'example.com')).toBeNull()
  })

  it('refuses a label that makes the FQDN longer than 253 characters, and accepts one that makes it exactly 253', () => {
    const domain = `${label(63, 'b')}.${label(63, 'c')}.${label(63, 'd')}.com`
    // 63 + 1 + 63 + 1 + 63 + 1 + 3 = 195 characters of domain, a dot, and 57 left for the label
    const room = FQDN_MAX - domain.length - 1

    expect(room).toBe(57)
    expect(normalizeSubdomainLabel(label(room), domain)).toBe(label(room))
    expect(normalizeSubdomainLabel(label(room + 1), domain)).toBeNull()
  })

  it('takes @ alone, the domain itself, whatever the length of the domain', () => {
    const longest = nameOfLength(FQDN_MAX)

    expect(APEX_LABEL).toBe('@')
    expect(normalizeSubdomainLabel('@', 'example.com')).toBe('@')
    expect(normalizeSubdomainLabel('@', longest)).toBe('@')
  })

  it.each([['@@'], ['@.api'], ['api.@'], ['a@b'], ['@ '], ['＠']])('refuses %s', (raw) => {
    expect(normalizeSubdomainLabel(raw, 'example.com')).toBeNull()
  })

  it('checks the label against the domain it is for', () => {
    const domain = 'xn--mller-kva.de'

    expect(normalizeSubdomainLabel('staging', domain)).toBe('staging')
    expect(normalizeSubdomainLabel('api.staging', domain)).toBe('api.staging')
  })
})

describe('toFqdn and toUnicodeName', () => {
  it('joins the label and the domain with a dot', () => {
    expect(toFqdn('api.staging', 'example.com')).toBe('api.staging.example.com')
  })

  it('answers the domain name alone for @', () => {
    expect(toFqdn('@', 'example.com')).toBe('example.com')
  })

  it('shows the U-label form, and a plain name as it is', () => {
    expect(toUnicodeName('xn--mller-kva.de')).toBe('müller.de')
    expect(toUnicodeName('api.xn--mller-kva.de')).toBe('api.müller.de')
    expect(toUnicodeName('example.com')).toBe('example.com')
  })
})

describe('toAsciiSearch', () => {
  it.each([
    ['plain text', 'exam'],
    ['plain text with punctuation, as typed', ' 100%_x\\ '],
    ['capitals, which the conversion would lower', 'Example.COM'],
    ['blanks around a name, which the conversion would trim', ' example.com '],
    ['a trailing dot that the conversion would keep', 'example.com.'],
    ['nothing', '']
  ])('leaves %s as it is', (_label, raw) => {
    expect(toAsciiSearch(raw)).toBe(raw)
  })

  it.each([
    ['a whole IDN name', 'müller.de', 'xn--mller-kva.de'],
    ['a whole IDN label', 'müller', 'xn--mller-kva'],
    ['an IDN name with blanks around', '  müller.de  ', 'xn--mller-kva.de'],
    ['capitals', 'MÜLLER.DE', 'xn--mller-kva.de'],
    ['one character, and no ASCII character with it', 'ü', 'xn--tda'],
    ['a name with no ASCII character at all', 'бюро.рф', 'xn--90a0af9c.xn--p1ai']
  ])('converts %s to its A-label form', (_label, raw, expected) => {
    expect(toAsciiSearch(raw)).toBe(expected)
  })

  it.each([
    ['a space inside', 'müller de'],
    ['a percent sign', 'müller%'],
    ['a slash', 'müller/x'],
    ['a letter the conversion refuses (a tatweel)', 'müller\u0640'],
    ['a mixed A-label', 'xn--müller']
  ])('keeps what was typed when %s stops the conversion', (_label, raw) => {
    expect(toAsciiSearch(raw)).toBe(raw)
  })
})

describe('normalizeHost', () => {
  it.each([
    ['a single label', 'db1', 'db1'],
    ['a single label that ends in digits', 'db12', 'db12'],
    ['a LAN name', 'postgres.example.internal', 'postgres.example.internal'],
    ['capitals', 'DB1.Example.COM', 'db1.example.com'],
    ['hyphens', 'my-db-1.a-b.example', 'my-db-1.a-b.example'],
    ['a label that is all digits, not the last', '1.example.com', '1.example.com'],
    ['a last label with a digit', 'example.c0m', 'example.c0m'],
    ['an A-label', 'xn--mller-kva.de', 'xn--mller-kva.de'],
    ['one final dot, dropped', 'example.com.', 'example.com'],
    ['an IPv4 address', '192.0.2.7', '192.0.2.7'],
    ['an IPv6 address', '::1', '::1'],
    ['an IPv6 address in capitals', '2001:DB8::AB', '2001:db8::ab'],
    ['a label of 63 characters', `${label(63)}.com`, `${label(63)}.com`],
    ['a name of 253 characters', nameOfLength(FQDN_MAX), nameOfLength(FQDN_MAX)],
    ['a name of 253 characters and a final dot', `${nameOfLength(FQDN_MAX)}.`, nameOfLength(FQDN_MAX)]
  ])('stores %s as the host it is', (_label, raw, expected) => {
    expect(normalizeHost(raw)).toBe(expected)
  })

  it.each([
    ['nothing', ''],
    ['a dot', '.'],
    ['an empty label', 'a..com'],
    ['a leading dot', '.example.com'],
    ['two final dots', 'example.com..'],
    ['a leading hyphen', '-a.com'],
    ['a trailing hyphen', 'a-.com'],
    ['an underscore', 'a_b.com'],
    ['a space inside', 'a b.com'],
    ['a scheme', 'http://db1'],
    ['a port', 'db1:5432'],
    ['a path', 'db1/path'],
    ['a user', 'user@db1'],
    ['a query', 'db1?x=1'],
    ['brackets around an IPv6 address', '[::1]'],
    ['a zone id', 'fe80::1%eth0'],
    ['a percent escape', 'a%41.com'],
    ['a non-ASCII letter', 'müller.de'],
    // Found by the property test: the Kelvin sign lower-cases to a plain `k`, so `K` was stored as the host `k`.
    ['the Kelvin sign', '\u212A'],
    ['the Kelvin sign inside a name', 'db\u212A1.example.com'],
    ['the Kelvin sign in an IPv6-looking text', '2001:db8::\u212A'],
    ['a capital dotted I', 'DB\u0130.example.com'],
    ['a full-width letter', 'ＤＢ1.example.com'],
    ['a number', '5432'],
    ['a last label that is all digits', 'example.123'],
    ['a short dotted number that is no address', '1.2.3'],
    ['an IPv4 address that is not one', '256.1.1.1'],
    ['a label of 64 characters', `${label(64)}.com`],
    ['a name of 254 characters', nameOfLength(FQDN_MAX + 1)],
    ['a name of 254 characters and a final dot', `${nameOfLength(FQDN_MAX + 1)}.`],
    ['a bad label after a good one', 'good.-bad']
  ])('refuses %s', (_label, raw) => {
    expect(normalizeHost(raw)).toBeNull()
  })
})

describe('normalizeAddress', () => {
  it.each([
    ['localhost', 'localhost', 'localhost'],
    ['localhost in capitals', 'LocalHost', 'localhost'],
    ['an IPv4 address', '10.0.0.1', '10.0.0.1'],
    ['the loopback', '127.0.0.1', '127.0.0.1'],
    ['an IPv6 address', '::1', '::1'],
    ['a long IPv6 form', '2001:0DB8:0000:0000:0000:0000:0000:0005', '2001:db8::5'],
    ['an IPv4-mapped address', '::FFFF:192.0.2.1', '::ffff:c000:201']
  ])('stores %s in canonical form', (_label, raw, expected) => {
    expect(normalizeAddress(raw)).toBe(expected)
  })

  it.each([
    ['nothing', ''],
    ['a host name', 'db1.example.test'],
    ['a name that starts like localhost', 'localhost.'],
    ['three octets', '10.0.1'],
    ['a leading zero', '010.0.0.1'],
    ['an octet over 255', '10.0.0.256'],
    ['a netmask', '10.0.0.0/8'],
    ['a port', '10.0.0.1:80'],
    ['brackets', '[::1]'],
    ['a zone id', 'fe80::1%eth0'],
    ['two compressions', '1::2::3'],
    ['a space', '10.0.0.1 x']
  ])('refuses %s', (_label, raw) => {
    expect(normalizeAddress(raw)).toBeNull()
  })
})
