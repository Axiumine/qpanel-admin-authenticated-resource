import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { MAX_LIMIT, readPaging, readSearchPattern, readSort, SEARCH_MAX, type SortArg } from '../../src/lists/lists.mts'
import { outcomeOf } from '../support/refusal.mts'

const argument = (max: number) =>
  fc.oneof(fc.constant(null), fc.constant(undefined), fc.integer(), fc.integer({ min: -2, max: max + 2 }))

describe('readPaging', () => {
  it('answers a page inside the bounds, which it reads again unchanged, or refuses one outside them', async () => {
    await fc.assert(
      fc.property(argument(MAX_LIMIT), argument(5), fc.integer({ min: 1, max: MAX_LIMIT }), (limit, offset, byDefault) => {
        const args = { ...(limit === undefined ? {} : { limit }), ...(offset === undefined ? {} : { offset }) }
        const outcome = outcomeOf(() => readPaging(args, byDefault), 'BAD_USER_INPUT')
        const asked = { limit: limit ?? byDefault, offset: offset ?? 0 }

        expect(outcome.refused).toBe(asked.limit < 1 || asked.limit > MAX_LIMIT || asked.offset < 0)
        if (outcome.refused) return

        expect(outcome.value).toEqual(asked)
        expect(readPaging(outcome.value)).toEqual(outcome.value)
      }),
      { numRuns: 500 }
    )
  })
})

/** The parts of a LIKE pattern as PostgreSQL reads it with its default escape: a literal, `%` or `_`, as a regular expression. */
function likeToRegExp(pattern: string): RegExp {
  const parts = pattern.match(/\\[\s\S]|[\s\S]/gu) ?? []
  const source = parts.map((part) => {
    // PostgreSQL refuses a pattern that ends in the escape character.
    expect(part).not.toBe('\\')
    if (part === '%') return '[\\s\\S]*'
    if (part === '_') return '[\\s\\S]'

    return `\\u{${(part.codePointAt(part.startsWith('\\') ? 1 : 0) ?? 0).toString(16)}}`
  })

  return new RegExp(`^${source.join('')}$`, 'u')
}

/** Heavy in the characters a pattern reads as its own, and short, so that one text often holds another. */
const likeText = fc
  .array(fc.constantFrom('a', 'b', '%', '_', '\\', ' ', '.', "'", '\n'), { maxLength: 8 })
  .map((characters) => characters.join(''))

describe('readSearchPattern', () => {
  it('makes a pattern that matches exactly the texts that contain what was searched', async () => {
    await fc.assert(
      fc.property(likeText, likeText, likeText, likeText, (raw, before, after, other) => {
        const term = raw.trim()
        const pattern = readSearchPattern(raw)

        if (term === '') {
          expect(pattern).toBeUndefined()

          return
        }

        const like = likeToRegExp(pattern ?? '')

        expect(like.test(`${before}${term}${after}`)).toBe(true)
        expect(like.test(other)).toBe(other.includes(term))
      }),
      { numRuns: 500 }
    )
  })

  it('answers no search, a pattern or a refusal of a long text and a NUL, whatever the text', async () => {
    const long = fc.string({ unit: 'binary', minLength: SEARCH_MAX - 5, maxLength: SEARCH_MAX + 5 })
    const nul = fc.string().map((text) => `a\u0000${text}`)

    await fc.assert(
      fc.property(fc.oneof(fc.string({ unit: 'binary' }), long, nul, fc.constant(null), fc.constant(undefined)), (raw) => {
        const term = (raw ?? '').trim()
        const outcome = outcomeOf(() => readSearchPattern(raw), 'BAD_USER_INPUT')

        expect(outcome.refused).toBe(term.length > SEARCH_MAX || term.includes('\u0000'))
        if (outcome.refused) return

        expect(outcome.value === undefined).toBe(term === '')
      })
    )
  })
})

describe('readSort', () => {
  const key: fc.Arbitrary<SortArg<'name' | 'created' | 'expires'>> = fc.record(
    { field: fc.constantFrom('name', 'created', 'expires'), direction: fc.constantFrom('ASC', 'DESC') },
    { noNullPrototype: true }
  )
  const defaults = [{ field: 'created', direction: 'DESC' }] as const

  it("answers the caller's keys in their order, the defaults for none, and refuses a field named twice", async () => {
    await fc.assert(
      fc.property(fc.option(fc.array(key, { maxLength: 4 }), { nil: null }), (raw) => {
        const outcome = outcomeOf(() => readSort(raw, defaults), 'BAD_USER_INPUT')
        const fields = (raw ?? []).map((entry) => entry.field)

        expect(outcome.refused).toBe(fields.some((field, at) => fields.indexOf(field) !== at))
        if (outcome.refused) return

        expect(outcome.value).toBe(raw === null || raw.length === 0 ? defaults : raw)
      })
    )
  })
})
