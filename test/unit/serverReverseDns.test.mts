import { afterEach, describe, expect, it } from 'vitest'

import { readReverseDns, requireHeld, SERVER_REVERSE_DNS_MAX } from '../../src/modules/server/reverseDns.mts'
import { startTestApp, type TestApp } from '../support/app.mts'

/**
 * The reverse DNS names of a server's public addresses: what is read of them, and over the real stack and a fake PostgreSQL the
 * statements of the two writes and of the field.
 */
let running: TestApp | undefined

afterEach(async () => {
  await running?.stop()
  running = undefined
})

async function start(config: Parameters<typeof startTestApp>[0] = {}): Promise<TestApp> {
  running = await startTestApp(config)

  return running
}

const ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000'
const DATACENTER_ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0009'
const AT = new Date('2026-12-26T10:00:00.000Z')

const ROW = {
  id: ID,
  id_datacenter: DATACENTER_ID,
  name: 'web1',
  public_ipv4: ['203.0.113.5'],
  public_ipv6: ['2001:db8::/64'],
  created_at: AT,
  updated_at: AT,
  datacenter_name: 'FSN1'
}
const NAMES = [
  { address: '203.0.113.5', name: 'web1.example.com' },
  { address: '2001:db8::/64', name: 'web1.example.net' }
]

const answering = (sql: string): Record<string, unknown>[] => {
  if (sql.startsWith('select "address", "name"')) return NAMES
  if (sql.startsWith('select "name" from "qpanel"."datacenter"')) return [{ name: 'FSN1' }]

  return [ROW]
}

const CREATE = `mutation ($input: ServerInput!) { createServer(input: $input) { id } }`
const UPDATE = `mutation ($input: ServerUpdateInput!) { updateServer(id: "${ID}", input: $input) { id } }`
const BAD = { errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] }

const HELD = { sql: 'select "public_ipv4", "public_ipv6" from "qpanel"."server" where "id" = $1', parameters: [ID] }
const DELETE = { sql: 'delete from "qpanel"."server_reverse_dns" where "id_server" = $1', parameters: [ID] }
const INSERT = {
  sql: 'insert into "qpanel"."server_reverse_dns" ("address", "name", "id_server") values ($1, $2, $3), ($4, $5, $6)',
  parameters: ['203.0.113.5', 'web1.example.com', ID, '2001:db8::/64', 'web1.example.net', ID]
}

describe('readReverseDns', () => {
  const bad = expect.objectContaining({ code: 'BAD_USER_INPUT' })
  const entry = { address: '203.0.113.5', name: 'web1.example.com' }

  it('reads each address as a public list does and each name as a domain name, a null as none', () => {
    expect(readReverseDns(null)).toEqual([])
    expect(
      readReverseDns([
        { address: ' 2001:DB8:0::1/128 ', name: ' Web1.Example.COM. ' },
        { address: '2001:db8::/64', name: 'müller.de' }
      ])
    ).toEqual([
      { address: '2001:db8::1', name: 'web1.example.com' },
      { address: '2001:db8::/64', name: 'xn--mller-kva.de' }
    ])
  })

  it('takes a name of the longest length with its final dot', () => {
    const name = `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(61)}`

    expect(name).toHaveLength(253)
    expect(readReverseDns([{ ...entry, name: `${name}.` }])).toEqual([{ ...entry, name }])
  })

  it('takes one name for each entry of the two public lists', () => {
    const names = (length: number) =>
      Array.from({ length }, (_, index) => ({ address: `10.0.0.${String(index)}`, name: 'a.example.com' }))

    expect(SERVER_REVERSE_DNS_MAX).toBe(64)
    expect(readReverseDns(names(64))).toHaveLength(64)
    expect(() => readReverseDns(names(65))).toThrow(bad)
  })

  it.each([
    ['no address', [{ ...entry, address: 'web1' }]],
    ['localhost', [{ ...entry, address: 'localhost' }]],
    ['a blank name', [{ ...entry, name: ' ' }]],
    ['a name of one label', [{ ...entry, name: 'web1' }]],
    ['an address for a name', [{ ...entry, name: '203.0.113.6' }]],
    ['a name with a space', [{ ...entry, name: 'web 1.example.com' }]],
    ['a name too long', [{ ...entry, name: `${'a.'.repeat(127)}com` }]],
    [
      'an address twice in two spellings',
      [
        { ...entry, address: '2001:db8::1' },
        { ...entry, address: '2001:DB8:0::1' }
      ]
    ]
  ])('refuses %s', (_what, entries) => {
    expect(() => readReverseDns(entries)).toThrow(bad)
  })
})

describe('requireHeld', () => {
  const entry = { address: '2001:db8::1', name: 'web1.example.com' }

  it('takes a name of a held address however it is written, and no name', () => {
    expect(() => requireHeld([entry], ['2001:DB8:0::1'])).not.toThrow()
    expect(() => requireHeld([], [])).not.toThrow()
  })

  it('looks in every list, an absent one holding none', () => {
    const other = { address: '203.0.113.5', name: 'web1.example.com' }

    expect(() => requireHeld([entry, other], ['203.0.113.5'], ['2001:db8::1'])).not.toThrow()
    expect(() => requireHeld([entry], undefined, ['2001:db8::1'])).not.toThrow()
    expect(() => requireHeld([], undefined, undefined)).not.toThrow()
    expect(() => requireHeld([entry], ['203.0.113.5'], undefined)).toThrow(expect.objectContaining({ code: 'BAD_USER_INPUT' }))
  })

  it('refuses a name of an address that is not held', () => {
    expect(() => requireHeld([entry], ['2001:db8::1/64'])).toThrow(expect.objectContaining({ code: 'BAD_USER_INPUT' }))
  })
})

describe('the reverse DNS of a server', () => {
  const lists = { publicIpv4: ['203.0.113.5'], publicIpv6: ['2001:db8::/64'] }
  const create = (extra: Record<string, unknown>) => ({
    query: CREATE,
    variables: { input: { idDatacenter: DATACENTER_ID, name: 'web1', ...extra } }
  })

  it('is answered after the server, in the order of the addresses', async () => {
    const app = await start({ db: { rows: answering } })

    const response = await app.post({ query: `{ server(id: "${ID}") { publicReverseDns { address name } } }` })

    expect(response.json()).toEqual({ data: { server: { publicReverseDns: NAMES } } })
    expect(app.fakeDb.queries[1]).toEqual({
      sql: 'select "address", "name" from "qpanel"."server_reverse_dns" where "id_server" = $1 order by "address"',
      parameters: [ID]
    })
  })

  it('is written with a new server, in one transaction', async () => {
    const app = await start({ db: { rows: answering } })

    const response = await app.post(create({ ...lists, publicReverseDns: NAMES }))

    expect(response.json()).toEqual({ data: { createServer: { id: ID } } })
    expect(app.fakeDb.queries[2]).toEqual(INSERT)
    expect(app.fakeDb.transactions).toEqual(['begin', 'commit'])
  })

  it('refuses a new server a name of an address it was not given, before any statement', async () => {
    const app = await start({ db: { rows: answering } })

    expect((await app.post(create({ publicReverseDns: NAMES }))).json()).toMatchObject(BAD)
    expect(app.fakeDb.statements).toEqual([])
  })

  it('is replaced in one transaction with the update, after the public lists are read', async () => {
    const app = await start({ db: { rows: answering } })

    await app.post({ query: UPDATE, variables: { input: { publicReverseDns: NAMES } } })

    expect(app.fakeDb.queries.slice(1, 4)).toEqual([HELD, DELETE, INSERT])
    expect(app.fakeDb.transactions).toEqual(['begin', 'commit'])
  })

  it.each([[[]], [null]])('is emptied for %o', async (publicReverseDns) => {
    const app = await start({ db: { rows: answering } })

    await app.post({ query: UPDATE, variables: { input: { publicReverseDns } } })

    expect(app.fakeDb.queries[1]).toEqual(DELETE)
    expect(app.fakeDb.statements.some((sql) => sql.startsWith('insert'))).toBe(false)
  })

  it('is rolled back for an address the server does not hold', async () => {
    const app = await start({ db: { rows: answering } })
    const publicReverseDns = [{ address: '203.0.113.9', name: 'web1.example.com' }]

    const response = await app.post({ query: UPDATE, variables: { input: { publicReverseDns } } })

    expect(response.json()).toMatchObject(BAD)
    expect(app.fakeDb.statements.some((sql) => sql.includes('server_reverse_dns'))).toBe(false)
    expect(app.fakeDb.transactions).toEqual(['begin', 'rollback'])
  })

  it('is left alone, with no transaction, when it is not named', async () => {
    const app = await start({ db: { rows: answering } })

    await app.post({ query: UPDATE, variables: { input: { name: 'web2' } } })

    expect(app.fakeDb.statements.some((sql) => sql.includes('server_reverse_dns'))).toBe(false)
    expect(app.fakeDb.transactions).toEqual([])
  })
})
