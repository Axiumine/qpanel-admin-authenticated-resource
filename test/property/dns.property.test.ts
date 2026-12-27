import { isIP } from 'node:net'

import * as fc from 'fast-check'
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

/** What a label of a stored name may be (RFC 1035 and 1123). */
const isStoredLabel = (label: string): boolean =>
  label.length >= 1 && label.length <= 63 && /^[a-z0-9-]+$/u.test(label) && !label.startsWith('-') && !label.endsWith('-')

/** Pieces that make a text look like a name often enough to be accepted, mixed with what the conversion rewrites or drops. */
const PIECES = [
  ...['a', 'b', 'z', '0', '9', '-', '.', '.', 'com', 'de', 'xn--', '0x', 'mller-kva', ' ', '/', '%41', '@', ':', '?', '#'],
  ...[
    'ü',
    'É',
    'ß',
    '\u03C2',
    '\u0130',
    '\u212A',
    '\u0301',
    '\u05D0',
    '\u0627',
    '\u0661',
    '\u65E5',
    '\uFF21',
    '\uFF11',
    '\u00B2',
    '\uFB01',
    '\u00BD'
  ],
  ...['\u00AD', '\u00B7', '\u2044', '\u3002', '\uFF0E', '\uFE0F', '\u034F', '\u3164', '\u0000']
]

const nameish = fc.array(fc.constantFrom(...PIECES), { maxLength: 16 }).map((pieces) => pieces.join(''))

const anyText = fc.oneof(nameish, fc.string({ unit: 'binary', maxLength: 40 }), fc.domain(), fc.ipV4(), fc.ipV6())

const label = fc.stringMatching(/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/u).filter((text) => !text.startsWith('xn--'))

/** An ASCII name qPanel must store as it is: the last label starts with a letter, so it is never read as a number. */
const asciiName = fc
  .tuple(fc.array(label, { minLength: 1, maxLength: 3 }), fc.stringMatching(/^[a-z][a-z0-9]{0,10}$/u))
  .map(([labels, last]) => [...labels, last].join('.'))

/**
 * A name typed in its own script: letters, digits and marks of any block, the vulgar fractions and `Ŀ` among them, which the
 * conversion writes with a character (`⁄`, `·`) that cannot be typed back: `normalizeDomainName` refuses them, and the round trip below
 * holds for every name it does accept. At most one hyphen, so no `xn--` label is typed.
 */
const typedCharacter = fc
  .oneof(
    { weight: 4, arbitrary: fc.integer({ min: 0x30, max: 0x24f }) },
    { weight: 3, arbitrary: fc.integer({ min: 0x300, max: 0x6ff }) },
    { weight: 2, arbitrary: fc.integer({ min: 0x900, max: 0x33ff }) },
    { weight: 1, arbitrary: fc.integer({ min: 0x3400, max: 0x3ffff }) }
  )
  .map((codePoint) => String.fromCodePoint(codePoint))
  .filter((character) => /^[\p{L}\p{N}\p{M}]$/u.test(character))

const typedLabel = fc
  .array(fc.oneof(typedCharacter, fc.constantFrom(...'abcxyz019')), { minLength: 1, maxLength: 6 })
  .map((characters) => characters.join(''))

const typedName = fc
  .tuple(fc.array(typedLabel, { minLength: 2, maxLength: 3 }), fc.boolean())
  .map(([labels, hyphen]) => (hyphen ? `a-${labels.join('.')}` : labels.join('.')))

/** Names of the A-label form a subdomain may belong to, one of them with next to no room left. */
const DOMAINS = [
  'example.com',
  '1.example.com',
  'xn--mller-kva.de',
  'xn--4dbrk0ce.com',
  `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(53)}.com`
]

const domainName = fc.constantFrom(...DOMAINS)

describe('normalizeDomainName', () => {
  it('answers null or a storable ASCII name, which it stores again unchanged, whatever the text', async () => {
    await fc.assert(
      fc.property(fc.oneof(anyText, asciiName, typedName), (raw) => {
        const name = normalizeDomainName(raw)

        if (name === null) return

        const labels = name.split('.')

        expect(name.length).toBeLessThanOrEqual(FQDN_MAX)
        expect(labels.length).toBeGreaterThanOrEqual(2)
        expect(labels.filter((part) => !isStoredLabel(part))).toEqual([])
        expect(labels.at(-1)).not.toMatch(/^\d+$/u)
        expect(isIP(name)).toBe(0)
        expect(normalizeDomainName(name)).toBe(name)
        expect(normalizeDomainName(`${name}.`)).toBe(name)
      }),
      { numRuns: 500 }
    )
  })

  it('stores every ASCII name in lower case, however it is capitalised, with or without the final dot', async () => {
    await fc.assert(
      fc.property(asciiName, fc.boolean(), (name, dot) => {
        expect(normalizeDomainName(`${name.toUpperCase()}${dot ? '.' : ''}`)).toBe(name)
      })
    )
  })

  it('refuses a name with any character that is not a letter, a digit, a mark, a dot or a hyphen, wherever it is', async () => {
    const forbidden = fc
      .oneof(
        fc.constantFrom(...' /?#%@:[]\\_*\t\n', '\u0000', '\u00AD', '\u00B7', '\u2044', '\u3002', '\uFF0E', '\u200D'),
        fc.string({ unit: 'binary', minLength: 1, maxLength: 1 })
      )
      .filter((character) => !/^[\p{L}\p{N}\p{M}.-]+$/u.test(character))

    await fc.assert(
      fc.property(asciiName, forbidden, fc.nat(), (name, character, seed) => {
        const at = seed % (name.length + 1)

        expect(normalizeDomainName(`${name.slice(0, at)}${character}${name.slice(at)}`)).toBeNull()
      })
    )
  })

  it('stores the same name when the person types back what is shown to them', async () => {
    await fc.assert(
      fc.property(typedName, (raw) => {
        const name = normalizeDomainName(raw)

        if (name === null) return

        expect(normalizeDomainName(toUnicodeName(name))).toBe(name)
      }),
      { numRuns: 500 }
    )
  })

  it('refuses every name with a vulgar fraction or a Catalan l with a middle dot, wherever it stands', async () => {
    const untypeable = fc.constantFrom('\u00BC', '\u00BD', '\u00BE', '\u013F', '\u0140', '\u2150', '\u2153', '\u215F', '\u2189')

    await fc.assert(
      fc.property(typedName, untypeable, fc.nat(), (raw, character, seed) => {
        const at = seed % (raw.length + 1)
        const name = `${raw.slice(0, at)}${character}${raw.slice(at)}`

        expect(normalizeDomainName(name)).toBeNull()
        expect(normalizeSubdomainLabel(name.replaceAll('.', '-'), 'example.com')).toBeNull()
      })
    )
  })

  it('stores the composed and the decomposed spelling of a name as one', async () => {
    const word = fc
      .array(fc.constantFrom(...'abcdeéèêüöñåçø', '\u0301', '\u0308'), { minLength: 1, maxLength: 8 })
      .map((characters) => `a${characters.join('')}`)

    await fc.assert(
      fc.property(word, word, (first, second) => {
        const raw = `${first}.${second}`

        expect(normalizeDomainName(raw.normalize('NFD'))).toBe(normalizeDomainName(raw.normalize('NFC')))
      })
    )
  })
})

describe('normalizeSubdomainLabel', () => {
  it('answers null, the apex or a label that makes a storable FQDN and is stored again unchanged', async () => {
    await fc.assert(
      fc.property(fc.oneof(anyText, label, typedLabel, fc.constant(APEX_LABEL)), domainName, (raw, domain) => {
        const stored = normalizeSubdomainLabel(raw, domain)

        if (stored === null) return

        expect(normalizeSubdomainLabel(stored, domain)).toBe(stored)
        expect(normalizeDomainName(toFqdn(stored, domain))).toBe(toFqdn(stored, domain))
        expect(toFqdn(stored, domain).endsWith(domain)).toBe(true)
      }),
      { numRuns: 500 }
    )
  })
})

describe('normalizeHost', () => {
  // Found by this file: the Kelvin sign lower-cases to a plain `k`, so `K` was stored as a host that nobody typed.
  it('never stores a host that was typed with a non-ASCII character: it is stored as typed, or it is refused', async () => {
    await fc.assert(
      fc.property(fc.oneof(anyText, typedName), (raw) => {
        if (/[^\u0000-\u007f]/u.test(raw)) expect(normalizeHost(raw)).toBeNull()
      }),
      { numRuns: 500 }
    )
  })

  it('answers null or a lower-case ASCII host with no scheme, path or user, which it stores again unchanged', async () => {
    await fc.assert(
      fc.property(fc.oneof(anyText, asciiName, label, typedName), (raw) => {
        const host = normalizeHost(raw)

        if (host === null) return

        expect(host).toMatch(/^[a-z0-9.:-]+$/u)
        expect(isIP(host) !== 0 || (host.length <= FQDN_MAX && host.split('.').every(isStoredLabel))).toBe(true)
        expect(normalizeHost(host)).toBe(host)
      }),
      { numRuns: 500 }
    )
  })

  it('takes every IP literal in lower case and refuses it with a zone id', async () => {
    await fc.assert(
      fc.property(fc.oneof(fc.ipV4(), fc.ipV6()), fc.stringMatching(/^[a-z0-9]{1,8}$/u), (address, zone) => {
        expect(normalizeHost(address.toUpperCase())).toBe(address.toLowerCase())
        expect(normalizeHost(`${address}%${zone}`)).toBeNull()
      })
    )
  })
})

/** The eight groups of an IPv6 address written in hexadecimal, `::` filled with zeros. */
function groupsOf(address: string): number[] {
  const [head = '', tail] = address.split('::')
  const read = (part: string): number[] => (part === '' ? [] : part.split(':').map((group) => Number.parseInt(group, 16)))
  const before = read(head)

  if (tail === undefined) return before

  const after = read(tail)

  return [...before, ...Array.from({ length: 8 - before.length - after.length }, () => 0), ...after]
}

describe('normalizeAddress', () => {
  it('answers null or an address it stores again unchanged, whatever the text', async () => {
    const addressish = fc
      .array(fc.constantFrom(...'0123456789abcdefABCDEF:.%/[] ', '::', '1.2.3.4', 'localhost'), { maxLength: 20 })
      .map((pieces) => pieces.join(''))

    await fc.assert(
      fc.property(fc.oneof(anyText, addressish), (raw) => {
        const address = normalizeAddress(raw)

        if (address === null) return

        expect(address === 'localhost' || isIP(address) !== 0).toBe(true)
        expect(normalizeAddress(address)).toBe(address)
      }),
      { numRuns: 500 }
    )
  })

  it('stores every spelling of an IPv6 address as one canonical form of the same address', async () => {
    const group = fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 0xffff }))

    await fc.assert(
      fc.property(fc.array(group, { minLength: 8, maxLength: 8 }), (groups) => {
        const short = groups.map((value) => value.toString(16)).join(':')
        const long = groups.map((value) => value.toString(16).padStart(4, '0').toUpperCase()).join(':')
        const stored = normalizeAddress(short)

        expect(normalizeAddress(long)).toBe(stored)
        expect(stored).toMatch(/^[0-9a-f:]+$/u)
        expect(groupsOf(stored ?? '')).toEqual(groups)
      })
    )
  })
})

describe('toAsciiSearch', () => {
  it('leaves ASCII as typed and converting twice changes nothing more', async () => {
    await fc.assert(
      fc.property(anyText, (raw) => {
        const term = toAsciiSearch(raw)

        if (/^[\u0000-\u007f]*$/u.test(raw)) expect(term).toBe(raw)
        expect(toAsciiSearch(term)).toBe(term)
      }),
      { numRuns: 500 }
    )
  })

  it('finds a stored name by what is shown for it', async () => {
    await fc.assert(
      fc.property(typedName, (raw) => {
        const name = normalizeDomainName(raw)

        if (name === null) return

        expect(toAsciiSearch(toUnicodeName(name))).toBe(name)
      })
    )
  })
})
