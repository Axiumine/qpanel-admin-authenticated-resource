import { describe, expect, it } from 'vitest'

import { normalizeIban } from '../../src/input/iban.mts'
import { bodyOf, mod97, withCheckDigits } from '../support/iban.mts'

describe('normalizeIban', () => {
  // Published example IBANs, one per country: the arithmetic of the standard is pinned by these, not by the code.
  it.each([
    ['Italy', 'IT60X0542811101000000123456'],
    ['Germany', 'DE89370400440532013000'],
    ['United Kingdom', 'GB82WEST12345698765432'],
    ['France', 'FR1420041010050500013M02606'],
    ['Spain', 'ES9121000418450200051332'],
    ['Norway, the shortest (15)', 'NO9386011117947'],
    ['Malta, the longest of the registry (31)', 'MT84MALT011000012345MTLCAST001S'],
    ['Russia (33)', 'RU0204452560040702810412345678901']
  ])('accepts the IBAN of %s', (_country, iban) => {
    expect(normalizeIban(iban)).toBe(iban)
  })

  it('removes every kind of space and upper-cases', () => {
    expect(normalizeIban(' it60 x054 2811 1010 0000 0123 456 ')).toBe('IT60X0542811101000000123456')
    expect(normalizeIban('IT60\tX054\n2811 1010 0000 0123 456')).toBe('IT60X0542811101000000123456')
    expect(normalizeIban('gb82west12345698765432')).toBe('GB82WEST12345698765432')
  })

  it('accepts every letter and digit the shape allows, upper or lower case', () => {
    for (const body of [bodyOf(11), bodyOf(30)]) {
      const iban = withCheckDigits('XA', body)

      expect(normalizeIban(iban)).toBe(iban.toUpperCase())
      expect(normalizeIban(iban.toLowerCase())).toBe(iban.toUpperCase())
    }
  })

  it('accepts 15 and 34 characters and refuses 14 and 35, as long as the check digits are right', () => {
    expect(normalizeIban(withCheckDigits('XA', bodyOf(11)))).not.toBeNull()
    expect(normalizeIban(withCheckDigits('XA', bodyOf(30)))).not.toBeNull()
    expect(normalizeIban(withCheckDigits('XA', bodyOf(10)))).toBeNull()
    expect(normalizeIban(withCheckDigits('XA', bodyOf(31)))).toBeNull()
  })

  it('refuses a wrong check, even by one digit', () => {
    expect(normalizeIban('IT60X0542811101000000123457')).toBeNull()
    expect(normalizeIban('IT61X0542811101000000123456')).toBeNull()
    expect(normalizeIban('DE89370400440532013001')).toBeNull()
  })

  it.each([
    ['nothing', ''],
    ['text', 'not an iban'],
    ['digits only', '00600542811101000000123456'],
    ['one country letter', 'I060X0542811101000000123456'],
    ['a symbol', 'IT60X054281110100000012345!'],
    ['a symbol in front', '!IT60X0542811101000000123456'],
    ['a symbol behind', 'IT60X0542811101000000123456!'],
    ['a hyphen', 'IT60-X054-2811-1010-0000-0123-456']
  ])('refuses %s', (_label, raw) => {
    expect(normalizeIban(raw)).toBeNull()
  })

  /**
   * Strings whose mod-97 check comes out right but whose shape is wrong, found by trying: nothing but the shape refuses them. Each
   * family is one way the shape can be wrong, and none may be empty or the test would prove nothing.
   */
  const pad = (n: number) => String(n).padStart(4, '0')
  const wrongShapes: [string, (n: number) => string][] = [
    ['three country letters', (n) => `ITA60X05428111010000${pad(n)}`],
    ['one country letter', (n) => `I60X05428111010000${pad(n)}`],
    ['one check digit', (n) => `IT6X05428111010000${pad(n)}`],
    ['three check digits', (n) => `IT601${'A'.repeat(26)}${pad(n)}`],
    ['35 characters', (n) => `IT60${'A'.repeat(27)}${pad(n)}`],
    ['14 characters', (n) => `IT60XAAAAA${pad(n)}`]
  ]

  it.each(wrongShapes)('refuses %s even when the check digits are right', (_label, make) => {
    const valid = Array.from({ length: 3000 }, (_unused, n) => make(n)).filter(
      (candidate) => mod97(`${candidate.slice(4)}${candidate.slice(0, 4)}`) === 1
    )

    expect(valid.length).toBeGreaterThan(5)

    for (const candidate of valid) expect(normalizeIban(candidate)).toBeNull()
  })
})
