import { createHash } from 'node:crypto'

import { afterEach, describe, expect, it } from 'vitest'

import { startTestApp, type TestApp } from '../support/app.mts'
import { TOKEN } from '../support/session.mts'
import { errorCodes, expectNoPlaintext, FAKE, OTHER_FAKE, RING, shape } from '../support/vault.mts'

/**
 * The other addresses, the host keys and the shared identities of the SSH side, over the real Koa and Apollo stack and a fake
 * PostgreSQL: the statements each operation sends, what it refuses before one, and what a refusal leaves behind.
 */
let running: TestApp | undefined

afterEach(async () => {
  await running?.stop()
  running = undefined
})

type Rows = (sql: string) => Record<string, unknown>[]

async function start(rows: Rows = () => [], failsOn?: RegExp, failure?: unknown): Promise<TestApp> {
  running = await startTestApp({
    db: { rows, ...(failsOn === undefined ? {} : { failsOn, failure }) },
    masterKeyRing: RING
  })

  return running
}

const ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000'
const USER_ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0001'
const IDENTITY_ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0002'
const OTHER_ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0003'
const SECRET_ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0004'
const WHEN = new Date('2026-12-21T10:00:00.000Z')
const ISO = '2026-12-21T10:00:00.000Z'

const SERVER = {
  id: ID,
  id_datacenter: OTHER_ID,
  name: 'web1',
  notes: null,
  created_at: WHEN,
  updated_at: WHEN,
  datacenter_name: 'home'
}

const USER = { id: USER_ID, id_server: ID, username: 'ada', created_at: WHEN, updated_at: WHEN }

const IDENTITY = {
  id: IDENTITY_ID,
  kind: 'key',
  label: 'team',
  public_key: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5 team',
  certificate: null,
  location: '~/.ssh/team',
  id_private_key_secret: SECRET_ID,
  id_passphrase_secret: null,
  id_pin_secret: null,
  created_at: WHEN,
  updated_at: WHEN,
  user_count: '2'
}

const IDENTITY_ANSWER = {
  id: IDENTITY_ID,
  kind: 'KEY',
  label: 'team',
  publicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5 team',
  certificate: null,
  location: '~/.ssh/team',
  hasPrivateKey: true,
  privateKeySecretId: SECRET_ID,
  hasPassphrase: false,
  passphraseSecretId: null,
  hasPin: false,
  pinSecretId: null,
  userCount: 2,
  createdAt: ISO,
  updatedAt: ISO
}

const IDENTITY_FIELDS =
  'id kind label publicKey certificate location hasPrivateKey privateKeySecretId hasPassphrase passphraseSecretId hasPin pinSecretId userCount createdAt updatedAt'

/** A host key line that is what it says: the base64 opens with the length and the name of its type. */
function hostKeyBlob(type: string, rest = 'made-up key bytes'): string {
  const fields = [type, rest].map((text) => {
    const length = Buffer.alloc(4)

    length.writeUInt32BE(text.length)

    return Buffer.concat([length, Buffer.from(text)])
  })

  return Buffer.concat(fields).toString('base64')
}

const BLOB = hostKeyBlob('ssh-ed25519')
const LINE = `ssh-ed25519 ${BLOB}`
const FINGERPRINT = `SHA256:${createHash('sha256').update(Buffer.from(BLOB, 'base64')).digest('base64').replace(/=+$/u, '')}`
const HOST_KEY = { id: OTHER_ID, id_server: ID, public_key: LINE, created_at: WHEN, updated_at: WHEN }
const HOST_KEY_ANSWER = { id: OTHER_ID, publicKey: LINE, keyType: 'ssh-ed25519', fingerprint: FINGERPRINT, createdAt: ISO }
const HOST_KEY_FIELDS = 'id publicKey keyType fingerprint createdAt'

/** The verb and the table of every statement, and whether it holds the row. */
const steps = (app: TestApp) =>
  app.fakeDb.statements.map((sql) => {
    const verb = sql.split(' ')[0]
    const table = /(?:from|into|update) "qpanel"\."(\w+)"/u.exec(sql)?.[1] ?? 'uuidv7'

    return `${verb} ${table}${sql.endsWith(' for update') ? ' for update' : ''}`
  })

const setAddresses = (addresses: string) =>
  `mutation { setSshAddresses(idServer: "${ID}", addresses: ${addresses}) { id label host port } }`
const addHostKey = `mutation ($idServer: ID!, $publicKey: String!) { addSshHostKey(idServer: $idServer, publicKey: $publicKey) { ${HOST_KEY_FIELDS} } }`
const createIdentity = (input: string) => `mutation { createSshIdentity(input: ${input}) { ${IDENTITY_FIELDS} } }`
const updateIdentity = (input: string) =>
  `mutation { updateSshIdentity(id: "${IDENTITY_ID}", input: ${input}) { ${IDENTITY_FIELDS} } }`
const setIdentities = (ids: string[]) =>
  `mutation { setSshUserIdentities(idSshUser: "${USER_ID}", idIdentities: ${JSON.stringify(ids)}) { username identities { label } } }`

const OPERATIONS: [string, string][] = [
  ['sshIdentities', '{ sshIdentities { total } }'],
  ['sshIdentity', `{ sshIdentity(id: "${ID}") { id } }`],
  ['setSshAddresses', setAddresses('[]')],
  ['addSshHostKey', `mutation { addSshHostKey(idServer: "${ID}", publicKey: "${LINE}") { id } }`],
  ['deleteSshHostKey', `mutation { deleteSshHostKey(id: "${ID}") }`],
  ['createSshIdentity', createIdentity('{ kind: KEY, label: "a" }')],
  ['updateSshIdentity', updateIdentity('{}')],
  ['deleteSshIdentity', `mutation { deleteSshIdentity(id: "${ID}") }`],
  ['setSshUserIdentities', setIdentities([])]
]

describe('every addition of the SSH module', () => {
  it.each(OPERATIONS)('%s needs the session: without one nothing reaches PostgreSQL', async (_name, query) => {
    const app = await start()
    const response = await app.post({ query }, { authorization: `Bearer ${TOKEN.replace('access:', 'refresh:')}` })

    expect(response.status).toBe(498)
    expect(app.fakeDb.statements).toEqual([])
  })

  it.each([
    ['setSshAddresses', `mutation { setSshAddresses(idServer: "no", addresses: []) { id } }`],
    ['addSshHostKey', `mutation { addSshHostKey(idServer: "no", publicKey: "${LINE}") { id } }`],
    ['deleteSshHostKey', 'mutation { deleteSshHostKey(id: "no") }'],
    ['sshIdentity', '{ sshIdentity(id: "no") { id } }'],
    ['updateSshIdentity', 'mutation { updateSshIdentity(id: "no", input: {}) { id } }'],
    ['deleteSshIdentity', 'mutation { deleteSshIdentity(id: "no") }'],
    ['setSshUserIdentities', 'mutation { setSshUserIdentities(idSshUser: "no", idIdentities: []) { id } }']
  ])('%s answers NOT_FOUND for an id that is no UUID, with no statement', async (_name, query) => {
    const app = await start()

    expect(errorCodes(await app.post({ query }))).toEqual(['NOT_FOUND'])
    expect(app.fakeDb.statements).toEqual([])
  })
})

describe('Server.sshAddresses', () => {
  it('reads the addresses of the server in their order', async () => {
    const app = await start((sql) =>
      sql.includes('"qpanel"."ssh_address"') ? [{ id: OTHER_ID, label: 'vpn', host: '10.0.0.1', port: 22 }] : [SERVER]
    )
    const response = await app.post({ query: `{ server(id: "${ID}") { sshAddresses { id label host port } } }` })

    expect(response.json()).toEqual({
      data: { server: { sshAddresses: [{ id: OTHER_ID, label: 'vpn', host: '10.0.0.1', port: 22 }] } }
    })
    expect(app.fakeDb.queries[1]).toEqual({
      sql: 'select "id", "label", "host", "port" from "qpanel"."ssh_address" where "id_server" = $1 order by "position"',
      parameters: [ID]
    })
  })
})

describe('setSshAddresses', () => {
  const answering: Rows = (sql) => {
    if (sql.includes('from "qpanel"."ssh_access"')) return [{ id_server: ID }]

    return sql.startsWith('select') ? [{ id: OTHER_ID, label: 'vpn', host: '10.0.0.1', port: 2222 }] : []
  }

  it('holds the endpoint, deletes the list, inserts the new one in order and answers it', async () => {
    const app = await start(answering)
    const response = await app.post({
      query: setAddresses('[{ label: " vpn ", host: "10.0.0.1", port: 2222 }, { label: "lan", host: "Web1.Lan" }]')
    })

    expect(response.json()).toEqual({
      data: { setSshAddresses: [{ id: OTHER_ID, label: 'vpn', host: '10.0.0.1', port: 2222 }] }
    })
    expect(steps(app)).toEqual([
      'select ssh_access for update',
      'delete ssh_address',
      'insert ssh_address',
      'select ssh_address'
    ])
    expect(app.fakeDb.queries[2]?.parameters).toEqual(['vpn', '10.0.0.1', 2222, ID, 0, 'lan', 'web1.lan', 22, ID, 1])
    expect(app.fakeDb.transactions).toEqual(['begin', 'commit'])
  })

  it('deletes them all for an empty list, and inserts and reads nothing', async () => {
    const app = await start(answering)
    const response = await app.post({ query: setAddresses('[]') })

    expect(response.json()).toEqual({ data: { setSshAddresses: [] } })
    expect(steps(app)).toEqual(['select ssh_access for update', 'delete ssh_address'])
  })

  it('answers NOT_FOUND for a server with no endpoint, and writes nothing', async () => {
    const app = await start()

    expect(errorCodes(await app.post({ query: setAddresses('[]') }))).toEqual(['NOT_FOUND'])
    expect(steps(app)).toEqual(['select ssh_access for update'])
    expect(app.fakeDb.transactions).toEqual(['begin', 'rollback'])
  })

  it('refuses a bad address before any statement', async () => {
    const app = await start(answering)
    const response = await app.post({ query: setAddresses('[{ label: "a", host: "no spaces here" }]') })

    expect(errorCodes(response)).toEqual(['BAD_USER_INPUT'])
    expect(app.fakeDb.statements).toEqual([])
  })

  it('answers CONFLICT for a label used twice, and rolls the whole list back', async () => {
    const app = await start(answering, /^insert into "qpanel"."ssh_address"/u, Object.assign(new Error('x'), { code: '23505' }))
    const response = await app.post({ query: setAddresses('[{ label: "a", host: "h" }]') })

    expect(errorCodes(response)).toEqual(['CONFLICT'])
    expect(app.fakeDb.transactions).toEqual(['begin', 'rollback'])
  })
})

describe('the host keys of a server', () => {
  it('reads them oldest first, each with its type and fingerprint', async () => {
    const app = await start((sql) => (sql.includes('"qpanel"."ssh_host_key"') ? [HOST_KEY] : [SERVER]))
    const response = await app.post({ query: `{ server(id: "${ID}") { sshHostKeys { ${HOST_KEY_FIELDS} } } }` })

    expect(response.json()).toEqual({ data: { server: { sshHostKeys: [HOST_KEY_ANSWER] } } })
    expect(app.fakeDb.queries[1]).toEqual({
      sql: 'select * from "qpanel"."ssh_host_key" where "id_server" = $1 order by "id"',
      parameters: [ID]
    })
  })

  it('adds the line without its comment, after checking that the server exists', async () => {
    const app = await start((sql) => (sql.startsWith('insert') ? [HOST_KEY] : [{ id: ID }]))
    const response = await app.post({
      query: addHostKey,
      variables: { idServer: ID, publicKey: `  ${LINE} root@web1  ` }
    })

    expect(response.json()).toEqual({ data: { addSshHostKey: HOST_KEY_ANSWER } })
    expect(steps(app)).toEqual(['select server', 'insert ssh_host_key'])
    expect(app.fakeDb.queries[1]?.parameters).toEqual([ID, LINE])
  })

  it('answers NOT_FOUND for a server that is not there, and inserts nothing', async () => {
    const app = await start()
    const response = await app.post({ query: addHostKey, variables: { idServer: ID, publicKey: LINE } })

    expect(errorCodes(response)).toEqual(['NOT_FOUND'])
    expect(steps(app)).toEqual(['select server'])
  })

  it('answers CONFLICT for a key the server already has', async () => {
    const app = await start(
      () => [{ id: ID }],
      /^insert into "qpanel"."ssh_host_key"/u,
      Object.assign(new Error('x'), { code: '23505' })
    )
    const response = await app.post({ query: addHostKey, variables: { idServer: ID, publicKey: LINE } })

    expect(errorCodes(response)).toEqual(['CONFLICT'])
  })

  it('refuses a line that is not a host key before any statement', async () => {
    const app = await start()
    const response = await app.post({ query: addHostKey, variables: { idServer: ID, publicKey: 'not a key' } })

    expect(errorCodes(response)).toEqual(['BAD_USER_INPUT'])
    expect(app.fakeDb.statements).toEqual([])
  })

  it('deletes one, and answers NOT_FOUND for one that is not there', async () => {
    const app = await start((sql) => (sql.startsWith('delete') ? [{ id: OTHER_ID }] : []))
    const response = await app.post({ query: `mutation { deleteSshHostKey(id: "${OTHER_ID}") }` })

    expect(response.json()).toEqual({ data: { deleteSshHostKey: true } })
    expect(app.fakeDb.queries[0]).toEqual({
      sql: 'delete from "qpanel"."ssh_host_key" where "id" = $1 returning "id"',
      parameters: [OTHER_ID]
    })

    await app.stop()

    const none = await start()

    expect(errorCodes(await none.post({ query: `mutation { deleteSshHostKey(id: "${OTHER_ID}") }` }))).toEqual(['NOT_FOUND'])
  })
})

describe('the shared identities', () => {
  const COUNTED =
    'select "qpanel"."ssh_identity".*, (select count(*) as "users" from "qpanel"."ssh_user_identity" where "qpanel"."ssh_user_identity"."id_ssh_identity" = "qpanel"."ssh_identity"."id") as "user_count" from "qpanel"."ssh_identity"'
  const ORDER = 'order by lower("qpanel"."ssh_identity"."label"), "qpanel"."ssh_identity"."id"'
  const listing: Rows = (sql) => (sql.startsWith('select count(*)') ? [{ total: '7' }] : [IDENTITY])

  it('pages them by label, ignoring case, with how many users have each', async () => {
    const app = await start(listing)
    const response = await app.post({
      query: `{ sshIdentities(limit: 5, offset: 10) { items { ${IDENTITY_FIELDS} } total } }`
    })

    expect(response.json()).toEqual({ data: { sshIdentities: { items: [IDENTITY_ANSWER], total: 7 } } })
    expect(app.fakeDb.queries).toEqual([
      { sql: `${COUNTED} ${ORDER} limit $1 offset $2`, parameters: [5, 10] },
      { sql: 'select count(*) as "total" from "qpanel"."ssh_identity"', parameters: [] }
    ])
  })

  it('takes 25 from the start by default, and narrows the page and the total by the label', async () => {
    const app = await start(listing)

    await app.post({ query: '{ sshIdentities(search: " te_m ") { total } }' })

    expect(app.fakeDb.queries).toEqual([
      {
        sql: `${COUNTED} where "qpanel"."ssh_identity"."label" ilike $1 ${ORDER} limit $2 offset $3`,
        parameters: ['%te\\_m%', 25, 0]
      },
      { sql: 'select count(*) as "total" from "qpanel"."ssh_identity" where "label" ilike $1', parameters: ['%te\\_m%'] }
    ])
  })

  it('refuses a page of more than 100 before any statement', async () => {
    const app = await start()

    expect(errorCodes(await app.post({ query: '{ sshIdentities(limit: 101) { total } }' }))).toEqual(['BAD_USER_INPUT'])
    expect(app.fakeDb.statements).toEqual([])
  })

  it('reads one by its id', async () => {
    const app = await start(() => [IDENTITY])
    const response = await app.post({ query: `{ sshIdentity(id: "${IDENTITY_ID}") { ${IDENTITY_FIELDS} } }` })

    expect(response.json()).toEqual({ data: { sshIdentity: IDENTITY_ANSWER } })
    expect(app.fakeDb.queries).toEqual([
      { sql: `${COUNTED} where "qpanel"."ssh_identity"."id" = $1`, parameters: [IDENTITY_ID] }
    ])
  })

  it('answers NOT_FOUND for one that is not there', async () => {
    const app = await start()

    expect(errorCodes(await app.post({ query: `{ sshIdentity(id: "${IDENTITY_ID}") { id } }` }))).toEqual(['NOT_FOUND'])
  })

  it('creates one with its secrets under the purposes of an identity, in one transaction, and no user yet', async () => {
    const app = await start((sql) => {
      if (sql.startsWith('select uuidv7()')) return [{ id: SECRET_ID }]

      return sql.startsWith('insert into "qpanel"."ssh_identity"') ? [{ ...IDENTITY, user_count: undefined }] : []
    })
    const response = await app.post({
      query: createIdentity(
        `{ kind: SECURITY_KEY, label: " team ", privateKey: "${FAKE}", passphrase: "${OTHER_FAKE}", pin: "1234" }`
      )
    })

    expect(response.json()).toEqual({ data: { createSshIdentity: { ...IDENTITY_ANSWER, userCount: 0 } } })
    expect(steps(app)).toEqual([
      'select uuidv7',
      'insert secret',
      'select uuidv7',
      'insert secret',
      'select uuidv7',
      'insert secret',
      'insert ssh_identity'
    ])
    expect([1, 3, 5].map((index) => app.fakeDb.queries[index]?.parameters[1])).toEqual([
      'ssh_identity.private_key',
      'ssh_identity.passphrase',
      'ssh_identity.pin'
    ])
    expect(shape(app.fakeDb.queries[6]?.parameters ?? [])).toEqual(['team', 'security_key', SECRET_ID, SECRET_ID, SECRET_ID])
    expect(app.fakeDb.transactions).toEqual(['begin', 'commit'])
    expectNoPlaintext(app, response, FAKE, OTHER_FAKE)
  })

  it('leaves no secret behind when the label is taken', async () => {
    const app = await start(
      (sql) => (sql.startsWith('select uuidv7()') ? [{ id: SECRET_ID }] : []),
      /^insert into "qpanel"."ssh_identity"/u,
      Object.assign(new Error('x'), { code: '23505' })
    )
    const response = await app.post({ query: createIdentity(`{ kind: KEY, label: "team", privateKey: "${FAKE}" }`) })

    expect(errorCodes(response)).toEqual(['CONFLICT'])
    expect(app.fakeDb.transactions).toEqual(['begin', 'rollback'])
    expectNoPlaintext(app, response, FAKE)
  })

  const updating: Rows = (sql) => {
    if (sql.startsWith('select uuidv7()')) return [{ id: OTHER_ID }]
    if (sql.startsWith('update')) return [{ id: IDENTITY_ID }]

    return [IDENTITY]
  }

  it('updates one it holds: a secret in place, a new one, then the row, then reads it with its users', async () => {
    const app = await start(updating)
    const response = await app.post({
      query: updateIdentity(`{ label: "crew", privateKey: "${FAKE}", passphrase: "${OTHER_FAKE}" }`)
    })

    expect(response.json()).toEqual({ data: { updateSshIdentity: IDENTITY_ANSWER } })
    expect(steps(app)).toEqual([
      'select ssh_identity for update',
      'update secret',
      'select uuidv7',
      'insert secret',
      'update ssh_identity',
      // the count of its users is a select of the same statement
      'select ssh_user_identity'
    ])
    expect(app.fakeDb.queries[3]?.parameters[1]).toBe('ssh_identity.passphrase')
    expect(app.fakeDb.queries[4]?.parameters).toEqual(['crew', OTHER_ID, IDENTITY_ID])
    expect(app.fakeDb.transactions).toEqual(['begin', 'commit'])
    expectNoPlaintext(app, response, FAKE, OTHER_FAKE)
  })

  it('clears a pointer and only then deletes its secret', async () => {
    const app = await start(updating)

    await app.post({ query: updateIdentity('{ privateKey: null }') })

    expect(steps(app).slice(0, 3)).toEqual(['select ssh_identity for update', 'update ssh_identity', 'delete secret'])
    expect(app.fakeDb.queries[1]?.parameters).toEqual([null, IDENTITY_ID])
    expect(app.fakeDb.queries[2]?.parameters).toEqual([SECRET_ID])
  })

  it('refuses a PIN on a plain key after the one read, and writes nothing', async () => {
    const app = await start(updating)

    expect(errorCodes(await app.post({ query: updateIdentity('{ pin: "1" }') }))).toEqual(['BAD_USER_INPUT'])
    expect(steps(app)).toEqual(['select ssh_identity for update'])
    expect(app.fakeDb.transactions).toEqual(['begin', 'rollback'])
  })

  it('answers NOT_FOUND to an update of one that is not there', async () => {
    const app = await start()

    expect(errorCodes(await app.post({ query: updateIdentity('{}') }))).toEqual(['NOT_FOUND'])
  })

  it('deletes one', async () => {
    const app = await start(() => [{ id: IDENTITY_ID }])
    const response = await app.post({ query: `mutation { deleteSshIdentity(id: "${IDENTITY_ID}") }` })

    expect(response.json()).toEqual({ data: { deleteSshIdentity: true } })
    expect(app.fakeDb.queries).toEqual([
      { sql: 'delete from "qpanel"."ssh_identity" where "id" = $1 returning "id"', parameters: [IDENTITY_ID] }
    ])
  })

  it('answers NOT_FOUND to the delete of one that is not there', async () => {
    const app = await start()

    expect(errorCodes(await app.post({ query: `mutation { deleteSshIdentity(id: "${IDENTITY_ID}") }` }))).toEqual(['NOT_FOUND'])
  })

  it('answers CONFLICT to the delete of one a user has', async () => {
    const app = await start(() => [], /^delete/u, Object.assign(new Error('x'), { code: '23001' }))

    expect(errorCodes(await app.post({ query: `mutation { deleteSshIdentity(id: "${IDENTITY_ID}") }` }))).toEqual(['CONFLICT'])
  })
})

describe('setSshUserIdentities', () => {
  const answering: Rows = (sql) => {
    if (sql.startsWith('update "qpanel"."ssh_user"')) return [USER]
    if (sql.startsWith('select "id" from "qpanel"."ssh_identity"')) return [{ id: IDENTITY_ID }, { id: OTHER_ID }]

    return sql.startsWith('select "qpanel"."ssh_identity"') ? [{ ...IDENTITY, id_ssh_user: USER_ID }] : []
  }

  it('holds the user, deletes its links and writes the new ones, each identity once', async () => {
    const app = await start(answering)
    const response = await app.post({ query: setIdentities([IDENTITY_ID, OTHER_ID, IDENTITY_ID.toUpperCase()]) })

    expect(response.json()).toEqual({ data: { setSshUserIdentities: { username: 'ada', identities: [{ label: 'team' }] } } })
    expect(steps(app).slice(0, 4)).toEqual([
      'update ssh_user',
      'delete ssh_user_identity',
      'select ssh_identity',
      'insert ssh_user_identity'
    ])
    expect(app.fakeDb.queries[2]?.parameters).toEqual([IDENTITY_ID, OTHER_ID])
    expect(app.fakeDb.queries[3]?.parameters).toEqual([USER_ID, IDENTITY_ID, USER_ID, OTHER_ID])
    expect(app.fakeDb.transactions).toEqual(['begin', 'commit'])
  })

  it('takes them all away for an empty list, and asks for no identity', async () => {
    const app = await start(answering)

    const response = await app.post({ query: setIdentities([]) })

    expect(errorCodes(response)).toEqual([])
    expect(steps(app).slice(0, 2)).toEqual(['update ssh_user', 'delete ssh_user_identity'])
    expect(app.fakeDb.statements.some((sql) => sql.startsWith('insert'))).toBe(false)
    expect(app.fakeDb.transactions).toEqual(['begin', 'commit'])
  })

  it('answers NOT_FOUND for a user that is not there, and writes no link', async () => {
    const app = await start()

    expect(errorCodes(await app.post({ query: setIdentities([]) }))).toEqual(['NOT_FOUND'])
    expect(steps(app)).toEqual(['update ssh_user'])
    expect(app.fakeDb.transactions).toEqual(['begin', 'rollback'])
  })

  it('refuses an id that names no identity, and rolls the old links back', async () => {
    const app = await start((sql) => (sql.startsWith('update') ? [USER] : []))

    expect(errorCodes(await app.post({ query: setIdentities([IDENTITY_ID]) }))).toEqual(['BAD_USER_INPUT'])
    expect(app.fakeDb.statements.some((sql) => sql.startsWith('insert'))).toBe(false)
    expect(app.fakeDb.transactions).toEqual(['begin', 'rollback'])
  })

  it('refuses a text that is no id before any statement', async () => {
    const app = await start()

    expect(errorCodes(await app.post({ query: setIdentities(['no']) }))).toEqual(['BAD_USER_INPUT'])
    expect(app.fakeDb.statements).toEqual([])
  })
})

describe('SshUser.identities of a user read with its server', () => {
  it('gives each user its own, from the one statement for all of them', async () => {
    const app = await start((sql) => {
      if (sql.startsWith('select "qpanel"."ssh_identity"')) return [{ ...IDENTITY, id_ssh_user: USER_ID }]
      if (sql.includes('from "qpanel"."ssh_user"')) return [USER, { ...USER, id: OTHER_ID, username: 'bob' }]

      return sql.startsWith('select "qpanel"."server"') ? [SERVER] : []
    })
    const response = await app.post({
      query: `{ server(id: "${ID}") { sshUsers { username identities { label userCount } } } }`
    })

    expect(response.json()).toEqual({
      data: {
        server: {
          sshUsers: [
            { username: 'ada', identities: [{ label: 'team', userCount: 2 }] },
            { username: 'bob', identities: [] }
          ]
        }
      }
    })
    expect(app.fakeDb.statements.filter((sql) => sql.startsWith('select "qpanel"."ssh_identity"'))).toHaveLength(1)
  })
})
