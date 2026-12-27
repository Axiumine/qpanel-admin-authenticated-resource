import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { PAYMENT_TERMS_MAX, readPaymentTermsDays, readPriceCents } from '../../src/input/billing.mts'
import { readId, readReferenceId } from '../../src/input/id.mts'
import { readNotes, readOptionalText, readRequiredText } from '../../src/input/text.mts'
import { outcomeOf } from '../support/refusal.mts'

const uuid = fc.stringMatching(/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/u)

/** A uuid in a spelling PostgreSQL might take and this service does not, or with something around it. */
const nearlyUuid = fc
  .tuple(uuid, fc.constantFrom(' ', '\n', '\u0000', 'a', "'", '}'))
  .chain(([id, extra]) =>
    fc.constantFrom(
      `${extra}${id}`,
      `${id}${extra}`,
      `{${id}}`,
      `urn:uuid:${id}`,
      id.replaceAll('-', ''),
      id.slice(1),
      `g${id.slice(1)}`
    )
  )

/** Blanks, NULs and surrogate halves are rare in random text and are what the reader is about. */
const freeText = fc.oneof(
  fc.string({ unit: 'binary', maxLength: 30 }),
  fc
    .array(fc.constantFrom('a', 'é', '\u{1F600}', ' ', '\t', '\n', '\u00A0', '\uFEFF', '\u0000', '\uD800'), { maxLength: 20 })
    .map((characters) => characters.join(''))
)

const max = fc.integer({ min: 1, max: 25 })

const blanks = fc.array(fc.constantFrom(' ', '\t', '\r', '\n', '\u00A0', '\u2028'), { maxLength: 4 }).map((all) => all.join(''))

describe('readId and readReferenceId', () => {
  it('answer the id as given for every uuid, in either case', async () => {
    await fc.assert(
      fc.property(uuid, (id) => {
        expect(readId(id)).toBe(id)
        expect(readReferenceId(id)).toBe(id)
      })
    )
  })

  it('refuse everything else, each with its own code', async () => {
    await fc.assert(
      fc.property(fc.oneof(nearlyUuid, fc.string({ unit: 'binary', maxLength: 50 })), (raw) => {
        expect(outcomeOf(() => readId(raw), 'NOT_FOUND')).toEqual({ refused: true })
        expect(outcomeOf(() => readReferenceId(raw), 'BAD_USER_INPUT')).toEqual({ refused: true })
      }),
      { numRuns: 500 }
    )
  })
})

describe('readOptionalText and readRequiredText', () => {
  it('answer a trimmed text that fits, null for a blank one, or refuse a long one and a NUL', async () => {
    await fc.assert(
      fc.property(freeText, max, (raw, limit) => {
        const text = raw.trim()
        const outcome = outcomeOf(() => readOptionalText(raw, limit), 'BAD_USER_INPUT')

        expect(outcome.refused).toBe(text !== '' && (text.length > limit || text.includes('\u0000')))
        if (outcome.refused) return

        expect(outcome.value).toBe(text === '' ? null : text)
        if (outcome.value !== null) expect(readOptionalText(outcome.value, limit)).toBe(outcome.value)
      }),
      { numRuns: 500 }
    )
  })

  it('make nothing of blanks around the text', async () => {
    await fc.assert(
      fc.property(freeText, blanks, blanks, max, (raw, before, after, limit) => {
        const read = (text: string) => outcomeOf(() => readOptionalText(text, limit), 'BAD_USER_INPUT')

        expect(read(`${before}${raw}${after}`)).toEqual(read(raw))
      })
    )
  })

  it('differ only on a blank text, which a required value refuses', async () => {
    await fc.assert(
      fc.property(freeText, max, (raw, limit) => {
        const optional = outcomeOf(() => readOptionalText(raw, limit), 'BAD_USER_INPUT')
        const required = outcomeOf(() => readRequiredText(raw, limit), 'BAD_USER_INPUT')
        const blank = !optional.refused && optional.value === null

        expect(required).toEqual(blank ? { refused: true } : optional)
      })
    )
  })

  it('read notes as any optional text of at most 10000 characters', async () => {
    const long = fc.integer({ min: 9_995, max: 10_005 }).map((length) => 'x'.repeat(length))

    await fc.assert(
      fc.property(fc.oneof(freeText, long), blanks, (text, around) => {
        const raw = `${around}${text}`

        expect(outcomeOf(() => readNotes(raw), 'BAD_USER_INPUT')).toEqual(
          outcomeOf(() => readOptionalText(raw, 10_000), 'BAD_USER_INPUT')
        )
      })
    )
  })
})

describe('readPriceCents and readPaymentTermsDays', () => {
  const given = fc.oneof(fc.constant(null), fc.integer(), fc.integer({ min: -3, max: PAYMENT_TERMS_MAX + 3 }))

  it('answer the number as given inside their range and refuse it outside, null included', async () => {
    await fc.assert(
      fc.property(given, (raw) => {
        const price = outcomeOf(() => readPriceCents(raw), 'BAD_USER_INPUT')
        const terms = outcomeOf(() => readPaymentTermsDays(raw), 'BAD_USER_INPUT')

        expect(price).toEqual(raw !== null && raw >= 0 ? { refused: false, value: raw } : { refused: true })
        expect(terms).toEqual(raw !== null && raw >= 0 && raw <= 365 ? { refused: false, value: raw } : { refused: true })
      }),
      { numRuns: 500 }
    )
  })
})
