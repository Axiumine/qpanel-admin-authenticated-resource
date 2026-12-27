import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { normalizeIban } from '../../src/input/iban.mts'
import { withCheckDigits } from '../support/iban.mts'

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
const DIGITS = '0123456789'

const country = fc.stringMatching(/^[A-Z]{2}$/u)

/** An IBAN in its electronic form, its check digits computed by the test's own arithmetic. */
const iban = fc.tuple(country, fc.stringMatching(/^[A-Z0-9]{11,30}$/u)).map(([code, body]) => withCheckDigits(code, body))

const blanks = fc
  .array(fc.constantFrom(' ', '\t', '\n', '\u00A0', '\u2009', '\u3000'), { maxLength: 3 })
  .map((all) => all.join(''))

/** The same IBAN as a person may write it: any capitals, blanks anywhere. */
const written = iban.chain((electronic) =>
  fc.array(fc.tuple(fc.boolean(), blanks), { minLength: electronic.length, maxLength: electronic.length }).map((styles) => ({
    electronic,
    text: styles.map(([lower, space], at) => `${space}${lower ? electronic[at]?.toLowerCase() : electronic[at]}`).join('')
  }))
)

describe('normalizeIban', () => {
  it('answers null or a compact upper-case IBAN, which it reads again unchanged, whatever the text', async () => {
    const ibanish = fc
      .array(fc.constantFrom(...LETTERS, ...DIGITS, ...'abz .-', '\u212A', '\u017F'), { maxLength: 40 })
      .map((characters) => characters.join(''))

    await fc.assert(
      fc.property(fc.oneof(fc.string({ unit: 'binary', maxLength: 50 }), ibanish, iban), (raw) => {
        const read = normalizeIban(raw)

        if (read === null) return

        expect(read).toMatch(/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/u)
        expect(read).toBe(raw.replace(/\s/gu, '').toUpperCase())
        expect(normalizeIban(read)).toBe(read)
      }),
      { numRuns: 500 }
    )
  })

  it('accepts every IBAN with the right check digits, however it is spaced and capitalised', async () => {
    await fc.assert(
      fc.property(written, ({ electronic, text }) => {
        expect(normalizeIban(text)).toBe(electronic)
      })
    )
  })

  it('catches any one digit or letter typed as another of its kind', async () => {
    await fc.assert(
      fc.property(iban, fc.nat(), fc.integer({ min: 1, max: 25 }), (electronic, seed, shift) => {
        const at = seed % electronic.length
        const typed = electronic.charAt(at)
        const alphabet = DIGITS.includes(typed) ? DIGITS : LETTERS
        // A shift of 1 to one less than the alphabet's length never lands on the same character.
        const other = alphabet.charAt((alphabet.indexOf(typed) + 1 + ((shift - 1) % (alphabet.length - 1))) % alphabet.length)

        expect(other).not.toBe(typed)
        expect(normalizeIban(`${electronic.slice(0, at)}${other}${electronic.slice(at + 1)}`)).toBeNull()
      }),
      { numRuns: 500 }
    )
  })

  it('catches two neighbouring digits of the account typed the wrong way round', async () => {
    const numeric = fc.tuple(country, fc.stringMatching(/^\d{11,30}$/u)).map(([code, body]) => withCheckDigits(code, body))

    await fc.assert(
      fc.property(numeric, fc.nat(), (electronic, seed) => {
        const at = 4 + (seed % (electronic.length - 5))
        const first = electronic.charAt(at)
        const second = electronic.charAt(at + 1)

        fc.pre(first !== second)
        expect(normalizeIban(`${electronic.slice(0, at)}${second}${first}${electronic.slice(at + 2)}`)).toBeNull()
      })
    )
  })
})
