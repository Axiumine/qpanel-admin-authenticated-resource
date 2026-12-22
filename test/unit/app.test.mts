import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'

import { getIntrospectionQuery } from 'graphql'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { MAX_QUERY_DEPTH, MAX_QUERY_TOKENS, MAX_RECURSIVE_SELECTIONS } from '../../src/app.mts'
import { AppError } from '../../src/errors/appError.mts'
import type { GraphQLModule } from '../../src/graphql/module.mts'
import { MODULES } from '../../src/graphql/modules.mts'
import { BODY_LIMIT } from '../../src/http/graphqlRoute.mts'
import { startTestApp, type TestApp } from '../support/app.mts'
import { KEYS, liveSession, NOW, OWN_FAMILY, TOKEN } from '../support/session.mts'
import { OTHER_SIGNER, sealed } from '../support/sessionKeys.mts'

const SESSION_QUERY = { query: '{ session { expiresAt } }' }

/** A module that exists to be broken: it raises whatever the test asks for, and has a recursive type for the depth limit. */
const probeModule: GraphQLModule = {
  name: 'probe',
  typeDefs: /* GraphQL */ `
    type Node {
      name: String
      child: Node
    }

    extend type Query {
      node: Node
      boom(kind: String!): String
    }
  `,
  resolvers: {
    Query: {
      node: () => ({ name: 'root', child: null }),
      boom: (_parent: unknown, args: { kind: string }) => {
        if (args.kind === 'conflict') throw new AppError('CONFLICT')
        if (args.kind === 'string') throw 'select * from secret where password = hunter2'
        throw new Error('relation "secret" does not exist: password=hunter2')
      }
    }
  }
}

function deepQuery(depth: number): string {
  return `{ node ${'{ child '.repeat(depth - 1)}{ name }${' }'.repeat(depth - 1)} }`
}

let running: TestApp | undefined

afterEach(async () => {
  await running?.stop()
  running = undefined
})

async function start(config: Parameters<typeof startTestApp>[0] = {}): Promise<TestApp> {
  running = await startTestApp({ modules: [...MODULES, probeModule], ...config })

  return running
}

const UNAUTHENTICATED = { errors: [{ message: 'Authentication required', extensions: { code: 'UNAUTHENTICATED' } }] }

describe('authentication of the GraphQL endpoint', () => {
  it('answers 498 UNAUTHENTICATED, the SPA refresh signal, when there is no Authorization header', async () => {
    const app = await start()
    const response = await app.post(SESSION_QUERY, { authorization: '' })

    expect(response.status).toBe(498)
    expect(response.json()).toEqual(UNAUTHENTICATED)
    expect(app.redis.calls).toEqual([])
  })

  it.each([['Bearer nonsense'], [`Basic ${TOKEN}`], [`Bearer refresh:${TOKEN.slice(7)}`], [TOKEN]])(
    'answers 498 for the header %j without reading Redis',
    async (header) => {
      const app = await start()
      const response = await app.post(SESSION_QUERY, { authorization: header })

      expect(response.status).toBe(498)
      expect(response.json()).toEqual(UNAUTHENTICATED)
      expect(app.redis.calls).toEqual([])
    }
  )

  it('answers 498 for a token no live session backs, after one read of one keyspace key', async () => {
    const app = await start({ redis: {} })
    const response = await app.post(SESSION_QUERY)

    expect(response.status).toBe(498)
    expect(response.json()).toEqual(UNAUTHENTICATED)
    expect(app.redis.calls).toEqual([`hGetAll ${KEYS.session(TOKEN)}`])
  })

  // ADR-053: a hash someone wrote into Redis by hand is no session. It is 498 like a token nobody issued, which says nothing about why.
  it.each([
    ['no signature', { adminId: '1', email: 'admin@example.test', familyId: OWN_FAMILY }],
    ['the signature of another key', OTHER_SIGNER.seal(KEYS.session(TOKEN), { adminId: '1', email: 'admin@example.test' })],
    [
      'a signature made for another key',
      sealed(KEYS.session('access:made-up-other-token'), { adminId: '1', email: 'admin@example.test' })
    ],
    [
      'a field added after the signature',
      { ...sealed(KEYS.session(TOKEN), { adminId: '1', email: 'admin@example.test' }), extra: 'x' }
    ]
  ])('answers 498 for a session hash with %s, as for an unknown token, and reads nothing else', async (_label, hash) => {
    const app = await start({ redis: { hashes: { [KEYS.session(TOKEN)]: hash }, ttls: { [KEYS.session(TOKEN)]: 1800 } } })
    const response = await app.post(SESSION_QUERY)

    expect(response.status).toBe(498)
    expect(response.json()).toEqual(UNAUTHENTICATED)
    expect(app.redis.calls).toEqual([`hGetAll ${KEYS.session(TOKEN)}`])
    expect(app.fakeDb.statements).toEqual([])
    expect(app.reported).toEqual([])
  })

  it('answers 403 FORBIDDEN for a session that is not the admin', async () => {
    const app = await start({ redis: liveSession(1800, { adminId: '2' }) })
    const response = await app.post(SESSION_QUERY)

    expect(response.status).toBe(403)
    expect(response.json()).toEqual({ errors: [{ message: 'Forbidden', extensions: { code: 'FORBIDDEN' } }] })
  })

  it('answers 500, masked, when Redis fails: the request is refused, not let through', async () => {
    const app = await start({ redis: { failReads: true } })
    const response = await app.post(SESSION_QUERY)

    expect(response.status).toBe(500)
    expect(response.json()).toEqual({
      errors: [{ message: 'Internal server error', extensions: { code: 'INTERNAL_SERVER_ERROR' } }]
    })
    expect(response.text).not.toContain('redis is down')
    expect(app.reported).toHaveLength(1)
  })

  it('authenticates before it reads the body: a bad body without a token is still 498', async () => {
    const app = await start()
    const response = await app.post('{ not json', { authorization: '' })

    expect(response.status).toBe(498)
  })

  it('protects introspection too', async () => {
    const app = await start()
    const response = await app.post({ query: '{ __schema { types { name } } }' }, { authorization: '' })

    expect(response.status).toBe(498)
  })
})

describe('the session query', () => {
  it('answers the expiry of the token: now plus the TTL left in Redis', async () => {
    const app = await start({ redis: liveSession(1800) })
    const response = await app.post(SESSION_QUERY)

    expect(response.status).toBe(200)
    expect(response.json()).toEqual({ data: { session: { expiresAt: new Date(NOW + 1_800_000).toISOString() } } })
    expect(app.redis.calls).toEqual([`hGetAll ${KEYS.session(TOKEN)}`, `ttl ${KEYS.session(TOKEN)}`])
  })

  it('never reads the database: the session lives in Redis', async () => {
    const app = await start()

    await app.post(SESSION_QUERY)

    expect(app.fakeDb.statements).toEqual([])
  })
})

describe('the shape of every failure', () => {
  it('answers GET on the endpoint with 405, whether or not it is authenticated', async () => {
    const app = await start()

    for (const headers of [{}, { authorization: `Bearer ${TOKEN}` }]) {
      const response = await fetch(`${app.url}/admin-authenticated-resource`, { headers })

      expect(response.status).toBe(405)
      expect(await response.json()).toEqual({
        errors: [{ message: 'Method not allowed', extensions: { code: 'METHOD_NOT_ALLOWED' } }]
      })
    }
  })

  it.each([['PUT'], ['DELETE'], ['PATCH']])('answers %s with 405', async (method) => {
    const app = await start()
    const response = await fetch(`${app.url}/admin-authenticated-resource`, { method })

    expect(response.status).toBe(405)
  })

  it('answers an unknown path with 404 NOT_FOUND', async () => {
    const app = await start()
    const response = await fetch(`${app.url}/anything-else`)

    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ errors: [{ message: 'Not found', extensions: { code: 'NOT_FOUND' } }] })
  })

  it('does not take a longer path for the endpoint', async () => {
    const app = await start()
    const response = await fetch(`${app.url}/admin-authenticated-resource/extra`, { method: 'POST' })

    expect(response.status).toBe(404)
  })

  it('answers malformed JSON with 400 BAD_REQUEST and no parser excerpt', async () => {
    const app = await start()
    const response = await app.post('{ "query": "{ session ')

    expect(response.status).toBe(400)
    expect(response.json()).toEqual({ errors: [{ message: 'Bad request', extensions: { code: 'BAD_REQUEST' } }] })
    expect(response.text).not.toContain('session')
  })

  it('answers a body over the limit with 413 PAYLOAD_TOO_LARGE', async () => {
    const app = await start()
    const response = await app.post({ query: '{ session { expiresAt } }', padding: 'x'.repeat(256 * 1024 + 1) })

    expect(BODY_LIMIT).toBe('256kb')
    expect(response.status).toBe(413)
    expect(response.json()).toEqual({ errors: [{ message: 'Payload too large', extensions: { code: 'PAYLOAD_TOO_LARGE' } }] })
  })

  it('accepts a body just under the limit', async () => {
    const app = await start()
    const response = await app.post({ query: '{ session { expiresAt } }', padding: 'x'.repeat(256 * 1024 - 200) })

    expect(response.status).toBe(200)
  })

  it('answers a request that fails CSRF prevention with the error shape and the fixed message', async () => {
    const app = await start()
    const response = await app.post(JSON.stringify(SESSION_QUERY), { 'content-type': 'text/plain' })

    expect(response.status).toBe(400)
    expect(response.headers.get('content-type')).toContain('application/json')
    expect(response.json()).toEqual({ errors: [{ message: 'Bad request', extensions: { code: 'BAD_REQUEST' } }] })
    expect(response.text).not.toMatch(/CSRF|preflight/i)
  })

  it('answers a JSON body with no operation with the error shape and the fixed message', async () => {
    const app = await start()
    const response = await app.post({})

    expect(response.status).toBe(400)
    expect(response.json()).toEqual({ errors: [{ message: 'Bad request', extensions: { code: 'BAD_REQUEST' } }] })
  })

  it('answers a syntax error with 400 and the fixed message, not the parser text', async () => {
    const app = await start()
    const response = await app.post({ query: '{ session { ' })

    expect(response.status).toBe(400)
    expect(response.json()).toEqual({ errors: [{ message: 'Bad request', extensions: { code: 'BAD_REQUEST' } }] })
    expect(response.text).not.toMatch(/Syntax|Expected|line/)
  })

  it('answers a validation error with 400 and no suggestion of a field name', async () => {
    const app = await start()
    const response = await app.post({ query: '{ sessio { expiresAt } }' })

    expect(response.status).toBe(400)
    expect(response.json()).toEqual({ errors: [{ message: 'Bad request', extensions: { code: 'BAD_REQUEST' } }] })
    expect(response.text).not.toMatch(/Did you mean|sessio/)
  })

  it.each([
    ['a scalar', 'query ($given: String!) { boom(kind: $given) }', 4242],
    ['an enum', 'query ($given: AuditEventSortField!) { auditEvents(sort: [{ field: $given }]) { total } }', 'action'],
    ['a missing variable', 'query ($given: String!) { boom(kind: $given) }', undefined]
  ])('answers %s that does not coerce with 400 BAD_USER_INPUT, without the value or the type', async (_what, query, given) => {
    const app = await start()
    const response = await app.post({ query, variables: { given } })

    expect(response.status).toBe(400)
    expect(response.json()).toEqual({ errors: [{ message: 'Invalid input', extensions: { code: 'BAD_USER_INPUT' } }] })
  })

  it('answers a resolver AppError in the errors array of a 200, with its code, its message, no path and no location', async () => {
    const app = await start()
    const response = await app.post({ query: '{ boom(kind: "conflict") }' })

    expect(response.status).toBe(200)
    expect(response.json()).toEqual({
      errors: [{ message: 'Conflict', extensions: { code: 'CONFLICT' } }],
      data: { boom: null }
    })
    expect(app.reported).toEqual([])
  })

  it.each([['error'], ['string']])(
    'masks a resolver that throws (%s): no message, no stack, and the cause is reported',
    async (kind) => {
      const app = await start()
      const response = await app.post({ query: `{ boom(kind: "${kind}") }` })

      expect(response.status).toBe(200)
      expect(response.json()).toEqual({
        errors: [{ message: 'Internal server error', extensions: { code: 'INTERNAL_SERVER_ERROR' } }],
        data: { boom: null }
      })
      expect(response.text).not.toMatch(/hunter2|secret|stacktrace|node_modules|\.mts/)
      expect(app.reported).toHaveLength(1)
    }
  )
})

describe('query depth', () => {
  it('allows a selection exactly as deep as the limit', async () => {
    const app = await start()
    const response = await app.post({ query: deepQuery(MAX_QUERY_DEPTH) })

    expect(response.status).toBe(200)
    expect(response.json()).toEqual({ data: { node: expect.anything() as unknown } })
  })

  it('refuses a selection one level deeper', async () => {
    const app = await start()
    const response = await app.post({ query: deepQuery(MAX_QUERY_DEPTH + 1) })

    expect(response.status).toBe(400)
    expect(response.json()).toEqual({ errors: [{ message: 'Bad request', extensions: { code: 'BAD_REQUEST' } }] })
  })
})

/** Fragments `F0` to `F<levels>`, each spreading the next one twice: `2^levels` selections out of a few hundred bytes. */
function fanOut(levels: number): string {
  const fragments = Array.from({ length: levels }, (_, i) => `fragment F${i} on Query { ...F${i + 1} ...F${i + 1} }`)

  return `{ ...F0 } ${fragments.join(' ')} fragment F${levels} on Query { __typename }`
}

/** One operation of one root field that makes `count` selections in all: the root field and `count - 1` aliases of a field inside it. */
const fields = (count: number) => `{ node { ${Array.from({ length: count - 1 }, (_, i) => `a${i}: name`).join(' ')} } }`

/**
 * A document of `tokens` tokens: operations of five tokens each, and a first one, of one root field, that is as long as what is left
 * over. Each operation has one root field, so what the document is refused for is its length.
 */
function documentOfTokens(tokens: number): string {
  const padding = ((tokens - 7) % 5) + 5
  const first = `query Q0 { node { ${'name '.repeat(padding)}} }`
  const rest = Array.from({ length: (tokens - 7 - padding) / 5 }, (_, i) => `query Q${i + 1} { __typename }`)

  return [first, ...rest].join(' ')
}

describe('query complexity', () => {
  const refused = { errors: [{ message: 'Bad request', extensions: { code: 'BAD_REQUEST' } }] }

  it('refuses fragments that multiply into millions of selections, before the depth rule walks them', async () => {
    const app = await start()
    const response = await app.post({ query: fanOut(22) })

    expect(response.status).toBe(400)
    expect(response.json()).toEqual(refused)
    expect(app.reported).toEqual([])
  })

  it.each([
    ['a spread of a fragment that does not exist', '{ ...Nope }'],
    ['a fragment that spreads itself', '{ ...A } fragment A on Query { ...A }'],
    ['two fragments that spread each other', '{ ...A } fragment A on Query { ...B } fragment B on Query { ...A }']
  ])('answers %s as a bad request, with nothing reported and nothing printed', async (_label, query) => {
    const printed = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const app = await start()
    const response = await app.post({ query })

    expect(response.status).toBe(400)
    expect(response.json()).toEqual(refused)
    expect(app.reported).toEqual([])
    expect(printed).not.toHaveBeenCalled()
    printed.mockRestore()
  })

  it('allows exactly the most selections an operation may have, and refuses one more', async () => {
    const app = await start()

    expect((await app.post({ query: fields(MAX_RECURSIVE_SELECTIONS) })).status).toBe(200)

    const over = await app.post({ query: fields(MAX_RECURSIVE_SELECTIONS + 1) })

    expect(over.status).toBe(400)
    expect(over.json()).toEqual(refused)
  })

  it('allows a document of exactly the most tokens, and refuses one more', async () => {
    const app = await start()

    expect((await app.post({ query: documentOfTokens(MAX_QUERY_TOKENS), operationName: 'Q0' })).status).toBe(200)

    const over = await app.post({ query: documentOfTokens(MAX_QUERY_TOKENS + 1), operationName: 'Q0' })

    expect(over.status).toBe(400)
    expect(over.json()).toEqual(refused)
    expect(app.reported).toEqual([])
  })

  it('leaves room for the introspection query a development tool sends', async () => {
    const app = await start()
    const response = await app.post({ query: getIntrospectionQuery() })

    expect(response.status).toBe(200)
    expect(response.json()).not.toHaveProperty('errors')
  })
})

// An alias runs a field again: a thousand aliases of one mutation are a thousand runs of it in one request, past every per-request limit.
describe('one root field per operation', () => {
  const refused = { errors: [{ message: 'Bad request', extensions: { code: 'BAD_REQUEST' } }] }

  it.each([
    ['two fields', '{ node { name } boom(kind: "x") }'],
    ['one field under two aliases', '{ a: node { name } b: node { name } }'],
    ['the same field twice', '{ node { name } node { name } }'],
    ['a field and __typename', '{ __typename node { name } }'],
    ['two fields in an inline fragment', '{ ... on Query { node { name } boom(kind: "x") } }'],
    ['one field beside an inline fragment with another', '{ node { name } ... { boom(kind: "x") } }'],
    ['two fields in a fragment that is spread', '{ ...F } fragment F on Query { node { name } __typename }'],
    ['a field and a fragment with a field', '{ __typename ...F } fragment F on Query { node { name } }'],
    [
      'two fragments with a field each',
      '{ ...A ...B } fragment A on Query { __typename } fragment B on Query { node { name } }'
    ],
    ['a fragment spread twice', '{ ...A ...A } fragment A on Query { __typename }'],
    ['a fragment in a fragment', '{ ...A } fragment A on Query { ...B __typename } fragment B on Query { node { name } }'],
    ['one operation of a document that has several', 'query A { __typename } query B { __typename __typename }']
  ])('refuses %s, with nothing reported', async (_label, query) => {
    const app = await start()
    const response = await app.post({ query, operationName: query.includes('query A') ? 'B' : undefined })

    expect(response.status).toBe(400)
    expect(response.json()).toEqual(refused)
    expect(app.reported).toEqual([])
  })

  it.each([
    ['a field', '{ node { name } }'],
    ['a field with selections of its own, aliased', '{ a: node { x: name y: name child { name } } }'],
    ['__typename alone', '{ __typename }'],
    ['an inline fragment with one field', '{ ... on Query { node { name } } }'],
    ['a fragment with one field', '{ ...F } fragment F on Query { node { name } }'],
    ['nested fragments that lead to one field', '{ ...A } fragment A on Query { ...B } fragment B on Query { node { name } }'],
    ['an introspection query', getIntrospectionQuery()]
  ])('allows %s', async (_label, query) => {
    const app = await start()
    const response = await app.post({ query })

    expect(response.status).toBe(200)
    expect(response.json()).not.toHaveProperty('errors')
  })

  it('says one thing for every refusal and quotes nothing of the document', async () => {
    const app = await start()
    const response = await app.post({ query: '{ secretField1 { x } secretField2 { y } }' })

    expect(response.status).toBe(400)
    expect(response.text).not.toMatch(/secretField|root field/u)
  })
})

describe('Apollo settings', () => {
  const internals = (app: TestApp) =>
    (
      app.app.apollo as unknown as {
        internals: { includeStacktraceInErrorResponses: boolean; csrfPreventionRequestHeaders: unknown }
      }
    ).internals

  it('turns stack traces off and CSRF prevention on', async () => {
    const app = await start()

    expect(internals(app).includeStacktraceInErrorResponses).toBe(false)
    expect(internals(app).csrfPreventionRequestHeaders).toBeTruthy()
  })

  it('has introspection on when the environment turns it on', async () => {
    const app = await start()
    const response = await app.post({ query: '{ __schema { queryType { name } } }' })

    expect(response.status).toBe(200)
    expect(response.json()).toEqual({ data: { __schema: { queryType: { name: 'Query' } } } })
  })

  it('has introspection off when the environment does not turn it on', async () => {
    const app = await start({ options: { introspection: false } })
    const response = await app.post({ query: '{ __schema { queryType { name } } }' })

    expect(response.status).toBe(400)
    expect(response.json()).toEqual({ errors: [{ message: 'Bad request', extensions: { code: 'BAD_REQUEST' } }] })
  })
})

describe('the Koa application', () => {
  // `X-Forwarded-For` is what the client wrote, with the address nginx saw appended at the end: only the last entry is nginx's.
  it('takes the client address from the last X-Forwarded-For entry only, the one nginx appended', async () => {
    const app = await start({ options: { trustProxy: true } })
    const request = Object.assign(new IncomingMessage(new Socket()), {
      headers: { 'x-forwarded-for': '203.0.113.9, 198.51.100.7' }
    })
    const context = app.app.koa.createContext(request, new ServerResponse(request))

    expect(app.app.koa.maxIpsCount).toBe(1)
    expect(context.ips).toEqual(['198.51.100.7'])
    expect(context.ip).toBe('198.51.100.7')
  })

  it('takes the socket address when the proxy is not trusted, whatever the header says', async () => {
    const app = await start({ options: { trustProxy: false } })
    const socket = new Socket()
    Object.defineProperty(socket, 'remoteAddress', { value: '192.0.2.44' })
    const request = Object.assign(new IncomingMessage(socket), { headers: { 'x-forwarded-for': '203.0.113.9' } })

    expect(app.app.koa.createContext(request, new ServerResponse(request)).ip).toBe('192.0.2.44')
  })

  it('trusts the proxy only when told to', async () => {
    const off = await start({ options: { trustProxy: false } })
    const offProxy = off.app.koa.proxy

    await off.stop()

    const on = await start({ options: { trustProxy: true } })

    expect(offProxy).toBe(false)
    expect(on.app.koa.proxy).toBe(true)
  })

  it('sends an unhandled Koa error to the reporter, never to the default listener that prints a stack', async () => {
    const app = await start()
    const error = new Error('emitted')

    app.app.koa.emit('error', error)

    expect(app.reported).toEqual([error])
    expect(app.app.koa.listenerCount('error')).toBe(1)
  })
})
