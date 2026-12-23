import { RateLimitError } from '@axiumine/qpanel-common/session/errors'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AppError } from '../../src/errors/appError.mts'
import { classifyError } from '../../src/errors/classify.mts'
import { ERROR_DEFINITIONS, type ErrorCode, toErrorBody, toFormattedError } from '../../src/errors/codes.mts'
import { createFormatError } from '../../src/errors/format.mts'
import { createErrorHandler } from '../../src/errors/handler.mts'
import { logError, summarizeError } from '../../src/errors/report.mts'
import { GraphQLError } from '../support/graphql.mts'

describe('ERROR_DEFINITIONS', () => {
  it('is the contract with the SPA: every code, its status and its one message', () => {
    expect(ERROR_DEFINITIONS).toEqual({
      UNAUTHENTICATED: { status: 498, message: 'Authentication required' },
      FORBIDDEN: { status: 403, message: 'Forbidden' },
      BAD_REQUEST: { status: 400, message: 'Bad request' },
      BAD_USER_INPUT: { status: 400, message: 'Invalid input' },
      INVALID_PASSWORD: { status: 400, message: 'Invalid password' },
      PASSWORD_REQUIRED: { status: 403, message: 'Password required' },
      WEAK_PASSWORD: { status: 400, message: 'Password does not meet the policy' },
      NOT_FOUND: { status: 404, message: 'Not found' },
      MAIL_UNAVAILABLE: { status: 503, message: 'Email is not available' },
      MAIL_FAILED: { status: 502, message: 'The email could not be sent' },
      METHOD_NOT_ALLOWED: { status: 405, message: 'Method not allowed' },
      CONFLICT: { status: 409, message: 'Conflict' },
      PAYLOAD_TOO_LARGE: { status: 413, message: 'Payload too large' },
      RATE_LIMITED: { status: 429, message: 'Too many requests' },
      GEOCODER_UNAVAILABLE: { status: 502, message: 'The place search is not available' },
      INTERNAL_SERVER_ERROR: { status: 500, message: 'Internal server error' }
    })
  })

  it('formats an error as its code and its message, and nothing else', () => {
    expect(toFormattedError('CONFLICT')).toEqual({ message: 'Conflict', extensions: { code: 'CONFLICT' } })
    expect(Object.keys(toFormattedError('CONFLICT'))).toEqual(['message', 'extensions'])
  })

  it('wraps it in the GraphQL response shape for an error raised outside execution', () => {
    expect(toErrorBody('NOT_FOUND')).toEqual({ errors: [{ message: 'Not found', extensions: { code: 'NOT_FOUND' } }] })
  })
})

describe('AppError', () => {
  it.each(Object.keys(ERROR_DEFINITIONS) as ErrorCode[])('%s carries its code, its fixed message and its status', (code) => {
    const error = new AppError(code)

    expect(error).toBeInstanceOf(Error)
    expect(error.name).toBe('AppError')
    expect(error.code).toBe(code)
    expect(error.message).toBe(ERROR_DEFINITIONS[code].message)
    expect(error.status).toBe(ERROR_DEFINITIONS[code].status)
  })
})

describe('classifyError', () => {
  it('reads the code of an AppError', () => {
    expect(classifyError(new AppError('FORBIDDEN'))).toBe('FORBIDDEN')
  })

  it('maps a rate limit of qpanel-common to RATE_LIMITED', () => {
    expect(classifyError(new RateLimitError())).toBe('RATE_LIMITED')
  })

  it.each([
    [400, 'BAD_REQUEST'],
    [413, 'PAYLOAD_TOO_LARGE'],
    [415, 'BAD_REQUEST']
  ])('maps an error with status %d (the body parser) to %s', (status, code) => {
    expect(classifyError(Object.assign(new Error('x'), { status }))).toBe(code)
  })

  it.each([
    ['23505', 'CONFLICT'],
    ['23503', 'CONFLICT'],
    ['23001', 'CONFLICT'],
    ['23514', 'BAD_USER_INPUT'],
    ['22001', 'BAD_USER_INPUT']
  ])('maps a driver error with SQLSTATE %s to %s', (sqlstate, code) => {
    expect(
      classifyError(
        Object.assign(new Error('duplicate key value violates unique constraint "registrar_name_unique"'), { code: sqlstate })
      )
    ).toBe(code)
  })

  it.each([
    ['a SQLSTATE this service does not map (a deadlock)', Object.assign(new Error('x'), { code: '40P01' })],
    ['a syntax error of SQL, which is a bug of ours', Object.assign(new Error('x'), { code: '42601' })],
    ['a Node error code', Object.assign(new Error('x'), { code: 'ECONNRESET' })],
    ['a code that is not text', Object.assign(new Error('x'), { code: 23505 })],
    ['a prototype key as the code', Object.assign(new Error('x'), { code: 'constructor' })]
  ])('masks %s as INTERNAL_SERVER_ERROR', (_label, thrown) => {
    expect(classifyError(thrown)).toBe('INTERNAL_SERVER_ERROR')
  })

  it('lets a status win over a code, as the stack knows its own errors first', () => {
    expect(classifyError(Object.assign(new Error('x'), { status: 413, code: '23505' }))).toBe('PAYLOAD_TOO_LARGE')
  })

  it.each([
    ['an error with a status the stack does not know', Object.assign(new Error('x'), { status: 404 })],
    ['a status that is not a number', Object.assign(new Error('x'), { status: '400' })],
    ['a plain error', new Error('select * from secret')],
    ['a string', 'boom'],
    ['null', null],
    ['undefined', undefined],
    ['an object with no status', {}]
  ])('masks %s as INTERNAL_SERVER_ERROR', (_label, thrown) => {
    expect(classifyError(thrown)).toBe('INTERNAL_SERVER_ERROR')
  })

  it('does not walk the prototype chain for a status', () => {
    expect(classifyError({ status: 'constructor' })).toBe('INTERNAL_SERVER_ERROR')
    expect(classifyError({ status: '__proto__' })).toBe('INTERNAL_SERVER_ERROR')
  })
})

describe('summarizeError', () => {
  it('gives the class name of an Error', () => {
    expect(summarizeError(new TypeError('x'))).toEqual({ name: 'TypeError' })
  })

  it('adds a string code (a SQLSTATE, a Node errno)', () => {
    expect(summarizeError(Object.assign(new Error('duplicate key value (secret-value)'), { code: '23505' }))).toEqual({
      name: 'Error',
      code: '23505'
    })
  })

  it('ignores a code that is not a string', () => {
    expect(summarizeError(Object.assign(new Error('x'), { code: 23505 }))).toEqual({ name: 'Error' })
  })

  it('names what was thrown when it is not an Error', () => {
    expect(summarizeError('a secret string')).toEqual({ name: 'string' })
    expect(summarizeError(null)).toEqual({ name: 'object' })
    expect(summarizeError(undefined)).toEqual({ name: 'undefined' })
    expect(summarizeError({ code: 'E_CODE' })).toEqual({ name: 'object', code: 'E_CODE' })
  })
})

describe('logError', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('writes the name and the code to stderr, never the message and never the stack', () => {
    const write = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    logError(Object.assign(new Error('password=hunter2'), { code: '28P01' }))

    expect(write).toHaveBeenCalledTimes(1)
    expect(write).toHaveBeenCalledWith('Unhandled error', { name: 'Error', code: '28P01' })
    expect(JSON.stringify(write.mock.calls)).not.toContain('hunter2')
  })
})

describe('createFormatError', () => {
  const unused = { message: 'ignored', extensions: { code: 'INTERNAL_SERVER_ERROR', stacktrace: ['at secret.ts:1'] } }

  function setup() {
    const reported: unknown[] = []

    return { reported, format: createFormatError((error) => reported.push(error)) }
  }

  it('answers an AppError raised in a resolver with its code and fixed message, and reports nothing', () => {
    const { format, reported } = setup()
    const wrapped = new GraphQLError('Conflict', { originalError: new AppError('CONFLICT'), path: ['client'] })

    expect(format({ ...unused, path: ['client'], locations: [{ line: 1, column: 2 }] }, wrapped)).toEqual({
      message: 'Conflict',
      extensions: { code: 'CONFLICT' }
    })
    expect(reported).toEqual([])
  })

  it('answers a rate limit with RATE_LIMITED', () => {
    const { format } = setup()

    expect(format(unused, new GraphQLError('x', { originalError: new RateLimitError(), path: ['reveal'] }))).toEqual(
      toFormattedError('RATE_LIMITED')
    )
  })

  it.each([
    ['BAD_USER_INPUT', 'BAD_USER_INPUT'],
    ['BAD_REQUEST', 'BAD_REQUEST'],
    ['GRAPHQL_PARSE_FAILED', 'BAD_REQUEST'],
    ['GRAPHQL_VALIDATION_FAILED', 'BAD_REQUEST'],
    ['OPERATION_RESOLUTION_FAILURE', 'BAD_REQUEST']
  ])('maps the Apollo code %s to %s with the fixed message, and reports nothing', (apolloCode, code) => {
    const { format, reported } = setup()
    const error = new GraphQLError('Cannot query field "secret" on type "Query". Did you mean "session"?')

    expect(format({ message: error.message, extensions: { code: apolloCode } }, error)).toEqual(
      toFormattedError(code as ErrorCode)
    )
    expect(reported).toEqual([])
  })

  it('masks anything else as INTERNAL_SERVER_ERROR and reports the ORIGINAL error, unwrapped', () => {
    const { format, reported } = setup()
    const original = new Error('relation "secret" does not exist: select password from secret')
    const wrapped = new GraphQLError(original.message, { originalError: original, path: ['client'] })

    expect(format(unused, wrapped)).toEqual({ message: 'Internal server error', extensions: { code: 'INTERNAL_SERVER_ERROR' } })
    expect(reported).toEqual([original])
  })

  it('masks an error with no code, and one with an unknown code', () => {
    const { format, reported } = setup()

    expect(format({ message: 'x' }, new GraphQLError('x'))).toEqual(toFormattedError('INTERNAL_SERVER_ERROR'))
    expect(format({ message: 'x', extensions: { code: 'SOMETHING_ELSE' } }, new GraphQLError('x'))).toEqual(
      toFormattedError('INTERNAL_SERVER_ERROR')
    )
    expect(format({ message: 'x', extensions: { code: 'constructor' } }, new GraphQLError('x'))).toEqual(
      toFormattedError('INTERNAL_SERVER_ERROR')
    )
    expect(reported).toHaveLength(3)
  })
})

describe('createErrorHandler', () => {
  function run(thrown: unknown) {
    const reported: unknown[] = []
    const ctx: { status?: number; body?: unknown } = {}
    const handler = createErrorHandler((error) => reported.push(error))
    const settled = handler(ctx as never, () => (thrown === undefined ? Promise.resolve() : Promise.reject(thrown)))

    return { ctx, reported, settled }
  }

  it('lets a request that throws nothing pass untouched', async () => {
    const { ctx, settled } = run(undefined)

    await settled

    expect(ctx).toEqual({})
  })

  it('answers an AppError with the status and the body of its code, and reports nothing', async () => {
    const { ctx, reported, settled } = run(new AppError('UNAUTHENTICATED'))

    await settled

    expect(ctx.status).toBe(498)
    expect(ctx.body).toEqual(toErrorBody('UNAUTHENTICATED'))
    expect(reported).toEqual([])
  })

  it('answers the body parser and the rate limiter with their codes', async () => {
    const tooLarge = run(Object.assign(new Error('request entity too large'), { status: 413 }))
    const limited = run(new RateLimitError())

    await Promise.all([tooLarge.settled, limited.settled])

    expect([tooLarge.ctx.status, tooLarge.ctx.body]).toEqual([413, toErrorBody('PAYLOAD_TOO_LARGE')])
    expect([limited.ctx.status, limited.ctx.body]).toEqual([429, toErrorBody('RATE_LIMITED')])
  })

  it('masks anything else as a 500 and reports the cause', async () => {
    const cause = new Error('connect ECONNREFUSED 192.0.2.201:6379')
    const { ctx, reported, settled } = run(cause)

    await settled

    expect(ctx.status).toBe(500)
    expect(ctx.body).toEqual(toErrorBody('INTERNAL_SERVER_ERROR'))
    expect(JSON.stringify(ctx.body)).not.toContain('ECONNREFUSED')
    expect(reported).toEqual([cause])
  })
})
