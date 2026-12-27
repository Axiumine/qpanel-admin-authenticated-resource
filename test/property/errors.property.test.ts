import { withholdText } from '@axiumine/qpanel-common/observability/sentry'
import type { ErrorEvent } from '@sentry/node'
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { AppError } from '../../src/errors/appError.mts'
import { classifyError } from '../../src/errors/classify.mts'
import { ERROR_DEFINITIONS, type ErrorCode, toErrorBody, toFormattedError } from '../../src/errors/codes.mts'
import { createFormatError } from '../../src/errors/format.mts'
import { createErrorHandler } from '../../src/errors/handler.mts'
import { summarizeError } from '../../src/errors/report.mts'

/** Marks every text that must stay inside: it is in none of the service's own messages. */
const CANARY = 'canary~7f3a'

const secret = fc.string({ unit: 'binary', maxLength: 20 }).map((text) => `${CANARY}${text}`)

const CODES = Object.keys(ERROR_DEFINITIONS) as ErrorCode[]

/** Statuses and codes that mean something to the classifier, near misses and the names a plain object would answer for. */
const status = fc.oneof(fc.constantFrom(400, 413, 415, 401, 500, '400', 'constructor', '__proto__'), fc.integer())
const sqlState = fc.oneof(
  fc.constantFrom('23505', '23503', '23001', '23514', '22001', '42P01', 'toString', '__proto__', 'ECONNREFUSED'),
  fc.string()
)

/** An error as a driver or a library throws it: words that carry data, and sometimes a status or a code. */
const foreignError = fc
  .record(
    { message: secret, detail: secret, status, code: sqlState },
    { requiredKeys: ['message', 'detail'], noNullPrototype: true }
  )
  .map(({ message, ...rest }) => Object.assign(new Error(message), rest))

const appError = fc.constantFrom(...CODES.filter((code) => code !== 'INTERNAL_SERVER_ERROR')).map((code) => new AppError(code))

const thrown = fc.oneof(
  foreignError,
  appError,
  secret,
  fc.constant(null),
  fc.constant(undefined),
  fc.record({ message: secret })
)

const anything = fc.anything({ withBigInt: true, withDate: true, withMap: true, withNullPrototype: true, withSet: true })

describe('classifyError', () => {
  it('answers a code of the contract for anything thrown', async () => {
    await fc.assert(
      fc.property(fc.oneof(anything, thrown, fc.record({ status: anything, code: anything })), (error) => {
        expect(CODES).toContain(classifyError(error))
      }),
      { numRuns: 500 }
    )
  })

  it('reads nothing of an error but its status and its code', async () => {
    await fc.assert(
      fc.property(status, sqlState, secret, anything, (httpStatus, code, message, extra) => {
        const error = Object.assign(new Error(message), { status: httpStatus, code, extra, detail: message })

        expect(classifyError(error)).toBe(classifyError({ status: httpStatus, code }))
      })
    )
  })
})

describe('summarizeError', () => {
  it('says a name and at most a code, never the words of the error', async () => {
    await fc.assert(
      fc.property(fc.oneof(foreignError, secret, fc.record({ message: secret, stack: secret })), (error) => {
        // `foreignError` draws its code from random text, which never holds the mark.
        const summary = summarizeError(error)

        expect(Object.keys(summary).filter((key) => key !== 'name' && key !== 'code')).toEqual([])
        expect(JSON.stringify(summary)).not.toContain(CANARY)
      })
    )
  })
})

describe('createFormatError', () => {
  const formatted = fc.record(
    {
      message: secret,
      path: fc.array(secret, { maxLength: 3 }),
      locations: fc.constant([{ line: 1, column: 2 }]),
      extensions: fc.record(
        {
          code: fc.oneof(
            fc.constantFrom('BAD_USER_INPUT', 'GRAPHQL_PARSE_FAILED', 'GRAPHQL_VALIDATION_FAILED', 'constructor'),
            secret
          ),
          stacktrace: fc.array(secret, { maxLength: 3 })
        },
        { requiredKeys: [], noNullPrototype: true }
      )
    },
    { requiredKeys: ['message'], noNullPrototype: true }
  )

  it('lets out a code and its fixed message alone, and reports exactly what it masks', async () => {
    await fc.assert(
      fc.property(formatted, thrown, (wire, error) => {
        const reported: unknown[] = []
        const answer = createFormatError((cause) => reported.push(cause))(wire, error)
        const code = answer.extensions?.['code'] as ErrorCode

        expect(CODES).toContain(code)
        expect(answer).toStrictEqual(toFormattedError(code))
        expect(JSON.stringify(answer)).not.toContain(CANARY)
        expect(reported).toStrictEqual(code === 'INTERNAL_SERVER_ERROR' ? [error] : [])
      }),
      { numRuns: 500 }
    )
  })
})

describe('createErrorHandler', () => {
  it('turns anything thrown into the status and body of one code, and never throws it again', async () => {
    await fc.assert(
      fc.property(thrown, async (error) => {
        const reported: unknown[] = []
        const handler = createErrorHandler((cause) => reported.push(cause))
        const ctx: { status?: number; body?: unknown } = {}
        const code = classifyError(error)

        await handler(ctx as Parameters<typeof handler>[0], () => Promise.reject(error))

        expect(ctx).toStrictEqual({ status: ERROR_DEFINITIONS[code].status, body: toErrorBody(code) })
        expect(JSON.stringify(ctx)).not.toContain(CANARY)
        expect(reported).toStrictEqual(code === 'INTERNAL_SERVER_ERROR' ? [error] : [])
      })
    )
  })
})

describe('withholdText', () => {
  const exception = fc.record(
    { type: fc.constantFrom('Error', 'TypeError'), value: secret },
    { requiredKeys: [], noNullPrototype: true }
  )

  const event: fc.Arbitrary<ErrorEvent> = fc
    .record(
      {
        message: secret,
        logentry: fc.record({ message: secret }),
        extra: fc.dictionary(secret, secret, { maxKeys: 3 }),
        breadcrumbs: fc.array(fc.record({ message: secret }), { maxLength: 3 }),
        request: fc.record({ url: secret, data: secret }),
        user: fc.record({ email: secret }),
        exception: fc.record({ values: fc.array(exception, { maxLength: 3 }) }, { requiredKeys: [], noNullPrototype: true })
      },
      { requiredKeys: [], noNullPrototype: true }
    )
    .map((fields) => ({ ...fields, type: undefined }) as ErrorEvent)

  it('sends nothing said in words, keeps the classes, and leaves the event it was given alone', async () => {
    await fc.assert(
      fc.property(event, (given) => {
        const before = structuredClone(given)
        const sent = withholdText(given)

        expect(JSON.stringify(sent)).not.toContain(CANARY)
        expect(sent.exception?.values?.map((value) => value.type)).toEqual(given.exception?.values?.map((value) => value.type))
        expect(withholdText(sent)).toStrictEqual(sent)
        expect(given).toEqual(before)
      })
    )
  })
})
