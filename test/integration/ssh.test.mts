import type { Database } from '@axiumine/qpanel-common/db/schema'
import type { Kysely } from 'kysely'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { openTestDatabase } from '../support/db.mts'
import { codesOf, gql, newRunPrefix } from '../support/gql.mts'
import { type LiveService, startLiveService } from '../support/service.mts'

/**
 * SSH access against the real thing: PostgreSQL as `qpanel_test_app` (the unique names, the checks, the cascades, the triggers
 * that delete secrets, the restrict of a jump user) with the master key ring file of a throwaway key, and the Redis cluster as
 * `qpanel_dev` (the session). Every datacenter carries this file's run prefix, and its servers and their SSH rows go with them.
 * Every password and key here is made up.
 */
const PREFIX = newRunPrefix()
const MISSING = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000'

const PASSWORD = 'an-obviously-made-up-ssh-password'
const OTP = 'an-obviously-made-up-one-time-seed'
const SECOND_PASSWORD = 'a-second-obviously-made-up-ssh-password'
const SECOND_OTP = 'a-second-obviously-made-up-one-time-seed'
const PASSPHRASE = 'an-obviously-made-up-passphrase'
const PIN = 'made-up-pin-0000'
const PRIVATE_KEY = '-----BEGIN MADE UP-----\r\nnot a key at all\r\n-----END MADE UP-----'
const STORED_PRIVATE_KEY = '-----BEGIN MADE UP-----\nnot a key at all\n-----END MADE UP-----\n'
const PUBLIC_KEY = 'ssh-ed25519 AAAAmadeup+/= ada@laptop of ada'
const SK_PUBLIC_KEY = 'sk-ssh-ed25519@openssh.com AAAAmadeup'
const CERTIFICATE = 'ssh-ed25519-cert-v01@openssh.com AAAAmadeup ada-cert'

let service: LiveService
let db: Kysely<Database>
let authorization: string

beforeAll(async () => {
  db = openTestDatabase()
  service = await startLiveService()
  authorization = (await service.login()).authorization
})

afterAll(async () => {
  await clean()
  await service.stop()
  await db.destroy()
})

afterEach(clean)

/** Deletes what this file made: the routes first (their jump users restrict), then the servers and the datacenters. */
async function clean() {
  const servers = await db
    .selectFrom('server')
    .innerJoin('datacenter', 'datacenter.id', 'server.idDatacenter')
    .select('server.id')
    .where('datacenter.name', 'like', `${PREFIX}%`)
    .execute()
  const ids = servers.map((row) => row.id)

  if (ids.length > 0) {
    await db.deleteFrom('sshAccess').where('idServer', 'in', ids).execute()
    await db.deleteFrom('server').where('id', 'in', ids).execute()
  }

  await db.deleteFrom('datacenter').where('name', 'like', `${PREFIX}%`).execute()
}

const ENDPOINT = `idServer host port knockSequence { port protocol } knockCloseSequence { port protocol } knockDelayMs
  knockOpenSeconds idJumpUser createdAt updatedAt
  jumps { idServer serverName idUser username host port keyLocations knockSequence { port protocol }
    knockCloseSequence { port protocol } knockDelayMs }`
const KEY = `id idSshUser kind label publicKey certificate location hasPrivateKey privateKeySecretId hasPassphrase
  passphraseSecretId hasPin pinSecretId createdAt updatedAt`
const LOGIN = 'id methods hasPassword passwordSecretId hasOtp otpSecretId notes'
const USER = `id idServer username shell notes hasPassword passwordSecretId logins { ${LOGIN} } keys { ${KEY} } createdAt updatedAt`

const SET_ENDPOINT = `mutation ($idServer: ID!, $input: SshEndpointInput!) { setSshEndpoint(idServer: $idServer, input: $input) { ${ENDPOINT} } }`
const DELETE_ENDPOINT = 'mutation ($idServer: ID!) { deleteSshEndpoint(idServer: $idServer) }'
const CREATE_USER = `mutation ($input: SshUserInput!) { createSshUser(input: $input) { ${USER} } }`
const UPDATE_USER = `mutation ($id: ID!, $input: SshUserUpdateInput!) { updateSshUser(id: $id, input: $input) { ${USER} } }`
const DELETE_USER = 'mutation ($id: ID!) { deleteSshUser(id: $id) }'
const CREATE_KEY = `mutation ($idSshUser: ID!, $input: SshKeyInput!) { createSshKey(idSshUser: $idSshUser, input: $input) { ${KEY} } }`
const UPDATE_KEY = `mutation ($id: ID!, $input: SshKeyUpdateInput!) { updateSshKey(id: $id, input: $input) { ${KEY} } }`
const DELETE_KEY = 'mutation ($id: ID!) { deleteSshKey(id: $id) }'
const GET_SERVER = `query ($id: ID!) { server(id: $id) { sshEndpoint { ${ENDPOINT} } sshUsers { ${USER} } } }`
const JUMP_USERS = `query ($idServer: ID!) { sshJumpUsers(idServer: $idServer) { idUser username idServer serverName datacenterName } }`
const DELETE_SERVER = 'mutation ($id: ID!) { deleteServer(id: $id) }'

interface Key {
  id: string
  idSshUser: string
  label: string
  privateKeySecretId: string | null
  passphraseSecretId: string | null
  pinSecretId: string | null
  createdAt: string
  updatedAt: string
}

interface Login {
  id: string
  methods: string[]
  passwordSecretId: string | null
  otpSecretId: string | null
  notes: string | null
}

interface User {
  id: string
  idServer: string
  username: string
  shell: string | null
  notes: string | null
  hasPassword: boolean
  passwordSecretId: string | null
  logins: Login[]
  keys: Key[]
  createdAt: string
  updatedAt: string
}

const run = (query: string, variables: Record<string, unknown>) => gql(service, authorization, query, variables)

/** The one field of an answer without errors. */
async function ok<T>(query: string, variables: Record<string, unknown>): Promise<T> {
  const answer = await run(query, variables)

  expect(answer.errors).toBeUndefined()

  return Object.values(answer.data ?? {})[0] as T
}

const refused = async (query: string, variables: Record<string, unknown>) => codesOf(await run(query, variables))

let datacenters = 0

async function server(name: string): Promise<string> {
  datacenters += 1

  const datacenter = await db
    .insertInto('datacenter')
    .values({ name: `${PREFIX}center-${datacenters}`, region: 'rack 1' })
    .returning('id')
    .executeTakeFirstOrThrow()
  const row = await db
    .insertInto('server')
    .values({ idDatacenter: datacenter.id, name })
    .returning('id')
    .executeTakeFirstOrThrow()

  return row.id
}

const createUser = (idServer: string, input: Record<string, unknown> = {}) =>
  ok<User>(CREATE_USER, { input: { idServer, username: 'deploy', logins: [{ methods: ['PUBLICKEY'] }], ...input } })

const setEndpoint = (idServer: string, input: Record<string, unknown> = {}) =>
  ok<Record<string, unknown>>(SET_ENDPOINT, { idServer, input: { host: 'web1.lan', ...input } })

const read = (id: string) => ok<{ sshEndpoint: Record<string, unknown> | null; sshUsers: User[] }>(GET_SERVER, { id })

async function secretRow(id: string) {
  return await db.selectFrom('secret').selectAll().where('id', '=', id).executeTakeFirst()
}

/** What `revealSecret` answers for the secret. */
const reveal = (id: string) => ok<string>('mutation ($id: ID!) { revealSecret(id: $id) }', { id })

/** The rows of SSH users, their ways to log in and their keys of a server, and the secrets they name. */
async function stored(idServer: string) {
  const users = await db.selectFrom('sshUser').selectAll().where('idServer', '=', idServer).orderBy('id').execute()
  const ids = users.map((user) => user.id)
  const logins =
    ids.length === 0 ? [] : await db.selectFrom('sshLogin').selectAll().where('idSshUser', 'in', ids).orderBy('id').execute()
  const keys = ids.length === 0 ? [] : await db.selectFrom('sshKey').selectAll().where('idSshUser', 'in', ids).execute()
  const secrets = [
    ...logins.flatMap((login) => [login.idPasswordSecret, login.idOtpSecret]),
    ...keys.flatMap((key) => [key.idPrivateKeySecret, key.idPassphraseSecret, key.idPinSecret])
  ].filter((id) => id !== null)

  return { users, logins, keys, secrets }
}

async function secretsLeft(ids: readonly string[]): Promise<number> {
  const rows = await db.selectFrom('secret').select('id').where('id', 'in', ids).execute()

  return rows.length
}

describe('the SSH endpoint of a server', () => {
  it('is none, with no users, until one is written', async () => {
    expect(await read(await server('web1'))).toStrictEqual({ sshEndpoint: null, sshUsers: [] })
  })

  it('takes port 22, no knock and no jump for what is left out, and stores the host in lower case', async () => {
    const idServer = await server('web1')
    const made = await setEndpoint(idServer, { host: '  WEB1.Example.LAN. ' })

    expect(made).toStrictEqual({
      idServer,
      host: 'web1.example.lan',
      port: 22,
      knockSequence: [],
      knockCloseSequence: [],
      knockDelayMs: null,
      knockOpenSeconds: null,
      idJumpUser: null,
      createdAt: made['createdAt'],
      updatedAt: made['updatedAt'],
      jumps: []
    })
    expect((await read(idServer)).sshEndpoint).toStrictEqual(made)
  })

  it('keeps the knock ports in their order, and writes the whole endpoint over the one there was', async () => {
    const idServer = await server('web1')
    const first = await setEndpoint(idServer, {
      host: '2001:db8::7',
      port: 2222,
      knockSequence: [{ port: 8000, protocol: 'UDP' }, { port: 7000 }, { port: 65_535, protocol: 'TCP' }],
      knockCloseSequence: [{ port: 1, protocol: 'UDP' }],
      knockDelayMs: 0,
      knockOpenSeconds: 86_400
    })

    expect(first).toMatchObject({
      host: '2001:db8::7',
      port: 2222,
      knockSequence: [
        { port: 8000, protocol: 'UDP' },
        { port: 7000, protocol: 'TCP' },
        { port: 65_535, protocol: 'TCP' }
      ],
      knockCloseSequence: [{ port: 1, protocol: 'UDP' }],
      knockDelayMs: 0,
      knockOpenSeconds: 86_400
    })
    expect(
      (await db.selectFrom('sshAccess').selectAll().where('idServer', '=', idServer).execute())[0]?.knockSequence
    ).toStrictEqual(['8000/udp', '7000/tcp', '65535/tcp'])

    const second = await setEndpoint(idServer, { port: null })

    expect(second).toMatchObject({
      host: 'web1.lan',
      port: 22,
      knockSequence: [],
      knockCloseSequence: [],
      knockDelayMs: null,
      knockOpenSeconds: null,
      createdAt: first['createdAt']
    })
    expect(Date.parse(second['updatedAt'] as string)).toBeGreaterThan(Date.parse(first['updatedAt'] as string))
  })

  it('answers NOT_FOUND for a server that does not exist, in a write and in a delete', async () => {
    for (const idServer of [MISSING, 'nope']) {
      expect(await refused(SET_ENDPOINT, { idServer, input: { host: 'web1' } })).toStrictEqual(['NOT_FOUND'])
      expect(await refused(DELETE_ENDPOINT, { idServer })).toStrictEqual(['NOT_FOUND'])
    }
  })

  it.each([
    ['a host with a user', { host: 'root@web1' }],
    ['a blank host', { host: ' ' }],
    ['port 0', { port: 0 }],
    ['port 65536', { port: 65_536 }],
    ['a close sequence without a knock', { knockCloseSequence: [{ port: 1 }] }],
    ['a pause without a knock', { knockDelayMs: 1 }],
    ['an open time without a knock', { knockOpenSeconds: 1 }],
    ['a jump user id that is no id', { idJumpUser: 'nope' }],
    ['a jump user that does not exist', { idJumpUser: MISSING }]
  ])('refuses %s, and writes nothing', async (_label, input) => {
    const idServer = await server('web1')

    expect(await refused(SET_ENDPOINT, { idServer, input: { host: 'web1', ...input } })).toStrictEqual(['BAD_USER_INPUT'])
    expect((await read(idServer)).sshEndpoint).toBeNull()
  })

  it('is deleted once, and leaves the users', async () => {
    const idServer = await server('web1')
    await setEndpoint(idServer)
    await createUser(idServer)

    expect(await ok(DELETE_ENDPOINT, { idServer })).toBe(true)
    expect(await refused(DELETE_ENDPOINT, { idServer })).toStrictEqual(['NOT_FOUND'])
    expect(await read(idServer)).toMatchObject({ sshEndpoint: null, sshUsers: [{ username: 'deploy' }] })
  })
})

describe('the SSH users of a server', () => {
  it('stores each secret encrypted for its purpose, answers none of them, and reveals each', async () => {
    const idServer = await server('web1')
    const answer = await run(CREATE_USER, {
      input: {
        idServer,
        username: '  CORP\\ada$ ',
        logins: [
          { methods: ['PUBLICKEY', 'PASSWORD'], password: PASSWORD, otp: OTP, notes: ' break glass ' },
          { methods: ['KEYBOARD_INTERACTIVE'], password: SECOND_PASSWORD, otp: SECOND_OTP }
        ],
        keys: [
          { kind: 'SECURITY_KEY', label: 'yubikey', publicKey: SK_PUBLIC_KEY, pin: PIN },
          {
            kind: 'CERTIFICATE',
            label: 'Issued',
            publicKey: PUBLIC_KEY,
            certificate: ` ${CERTIFICATE} `,
            location: ' ~/.ssh/id_issued ',
            privateKey: PRIVATE_KEY,
            passphrase: PASSPHRASE
          },
          { kind: 'KEY', label: 'agent' }
        ]
      }
    })
    const made = answer.data?.['createSshUser'] as User
    const [agent, issued, yubikey] = made.keys as [Key, Key, Key]

    const [first, second] = made.logins as [Login, Login]

    expect(answer.errors).toBeUndefined()
    for (const secret of [PASSWORD, OTP, SECOND_PASSWORD, SECOND_OTP, PASSPHRASE, PIN, 'not a key at all']) {
      expect(JSON.stringify(answer)).not.toContain(secret)
    }
    expect(made).toMatchObject({
      idServer,
      username: 'CORP\\ada$',
      logins: [
        { methods: ['PUBLICKEY', 'PASSWORD'], hasPassword: true, hasOtp: true, notes: 'break glass' },
        { methods: ['KEYBOARD_INTERACTIVE'], hasPassword: true, hasOtp: true, notes: null }
      ]
    })
    expect(made.keys).toMatchObject([
      {
        idSshUser: made.id,
        kind: 'KEY',
        label: 'agent',
        publicKey: null,
        certificate: null,
        location: null,
        hasPrivateKey: false,
        privateKeySecretId: null,
        hasPassphrase: false,
        passphraseSecretId: null,
        hasPin: false,
        pinSecretId: null
      },
      {
        kind: 'CERTIFICATE',
        label: 'Issued',
        publicKey: PUBLIC_KEY,
        certificate: CERTIFICATE,
        location: '~/.ssh/id_issued',
        hasPrivateKey: true,
        hasPassphrase: true,
        hasPin: false
      },
      { kind: 'SECURITY_KEY', label: 'yubikey', publicKey: SK_PUBLIC_KEY, hasPin: true, hasPrivateKey: false }
    ])
    expect(agent.createdAt).toBe(agent.updatedAt)

    const secrets: [string | null, string, string][] = [
      [first.passwordSecretId, 'ssh_user.password', PASSWORD],
      [first.otpSecretId, 'ssh_user.otp', OTP],
      [second.passwordSecretId, 'ssh_user.password', SECOND_PASSWORD],
      [second.otpSecretId, 'ssh_user.otp', SECOND_OTP],
      [issued.privateKeySecretId, 'ssh_key.private_key', STORED_PRIVATE_KEY],
      [issued.passphraseSecretId, 'ssh_key.passphrase', PASSPHRASE],
      [yubikey.pinSecretId, 'ssh_key.pin', PIN]
    ]

    for (const [id, purpose, plaintext] of secrets) {
      expect(await secretRow(id as string)).toMatchObject({ purpose })
      expect(await reveal(id as string)).toBe(plaintext)
    }

    expect((await read(idServer)).sshUsers).toStrictEqual([made])
  })

  it('lists them by username ignoring case, each with their own keys', async () => {
    const idServer = await server('web1')
    await createUser(idServer, {
      username: 'bob',
      keys: [
        { kind: 'KEY', label: 'b2' },
        { kind: 'KEY', label: 'B1' }
      ]
    })
    await createUser(idServer, { username: 'Carl' })
    await createUser(idServer, { username: 'ada', keys: [{ kind: 'KEY', label: 'a1' }] })
    await createUser(await server('web2'), { username: 'zed' })

    const users = (await read(idServer)).sshUsers

    expect(users.map((user) => [user.username, user.keys.map((key) => key.label)])).toStrictEqual([
      ['ada', ['a1']],
      ['bob', ['B1', 'b2']],
      ['Carl', []]
    ])
    expect(users[0]?.logins).toMatchObject([
      { methods: ['PUBLICKEY'], hasPassword: false, passwordSecretId: null, hasOtp: false, otpSecretId: null, notes: null }
    ])
  })

  it('needs a server that exists', async () => {
    for (const idServer of [MISSING, 'nope']) {
      expect(
        await refused(CREATE_USER, { input: { idServer, username: 'a', logins: [{ methods: ['PASSWORD'] }] } })
      ).toStrictEqual(['NOT_FOUND'])
    }
  })

  it('has a name that is unique on its server, case included, and writes nothing of a refused one', async () => {
    const idServer = await server('web1')
    await createUser(idServer)
    const input = { idServer, username: 'deploy', logins: [{ methods: ['PASSWORD'], password: PASSWORD }] }
    const before = await stored(idServer)

    expect(await refused(CREATE_USER, { input })).toStrictEqual(['CONFLICT'])
    expect(await stored(idServer)).toStrictEqual(before)
    expect((await createUser(idServer, { username: 'Deploy' })).username).toBe('Deploy')
  })

  it('writes the user and their keys together or not at all', async () => {
    const idServer = await server('web1')

    expect(
      await refused(CREATE_USER, {
        input: {
          idServer,
          username: 'a',
          logins: [{ methods: ['PASSWORD'], password: PASSWORD }],
          keys: [
            { kind: 'KEY', label: 'same', privateKey: PRIVATE_KEY },
            { kind: 'KEY', label: 'same' }
          ]
        }
      })
    ).toStrictEqual(['CONFLICT'])
    expect(await stored(idServer)).toStrictEqual({ users: [], logins: [], keys: [], secrets: [] })
  })

  it.each([
    ['a name that reads as an option', { username: '-oops' }],
    ['no way to log in', { logins: [] }],
    ['an empty way', { logins: [{ methods: [] }] }],
    ['a password asked twice', { logins: [{ methods: ['PASSWORD', 'PASSWORD'] }] }],
    ['the same way twice', { logins: [{ methods: ['PASSWORD'] }, { methods: ['PASSWORD'], notes: 'x' }] }],
    ['an empty password', { logins: [{ methods: ['PASSWORD'], password: '' }] }],
    ['an empty one-time secret', { logins: [{ methods: ['PASSWORD'], otp: '' }] }],
    ['a refused key', { keys: [{ kind: 'KEY', label: 'a', pin: PIN }] }]
  ])('refuses %s, and writes nothing', async (_label, input) => {
    const idServer = await server('web1')

    const whole = { idServer, username: 'a', logins: [{ methods: ['PASSWORD'] }], ...input }

    expect(await refused(CREATE_USER, { input: whole })).toStrictEqual(['BAD_USER_INPUT'])
    expect((await stored(idServer)).users).toStrictEqual([])
  })

  it('changes what an update names and nothing else: a secret of a way is added, replaced in place, or removed', async () => {
    const idServer = await server('web1')
    const made = await createUser(idServer, { logins: [{ methods: ['PASSWORD'], password: PASSWORD, notes: 'n' }] })
    const [way] = made.logins as [Login]
    const first = await secretRow(way.passwordSecretId as string)
    const change = async (input: Record<string, unknown>) =>
      await ok<User>(UPDATE_USER, { id: made.id, input: { logins: [{ id: way.id, methods: ['PASSWORD'], ...input }] } })

    const renamed = await ok<User>(UPDATE_USER, { id: made.id, input: { username: 'ops' } })

    expect(renamed).toMatchObject({ username: 'ops', logins: made.logins, createdAt: made.createdAt })
    expect(Date.parse(renamed.updatedAt)).toBeGreaterThan(Date.parse(made.updatedAt))

    const added = await change({ otp: OTP })
    const otpSecretId = added.logins[0]?.otpSecretId as string

    expect(added.username).toBe('ops')
    expect(added.logins).toStrictEqual([{ ...way, hasOtp: true, otpSecretId }])
    expect(await secretRow(way.passwordSecretId as string)).toStrictEqual(first)
    expect(await reveal(otpSecretId)).toBe(OTP)

    const replaced = await change({ methods: ['PASSWORD', 'PUBLICKEY'], password: SECOND_PASSWORD, notes: ' m ' })

    expect(replaced.logins).toStrictEqual([
      { ...way, methods: ['PASSWORD', 'PUBLICKEY'], hasOtp: true, otpSecretId, notes: 'm' }
    ])
    expect(await reveal(way.passwordSecretId as string)).toBe(SECOND_PASSWORD)

    const removed = await change({ password: null, otp: null, notes: null })

    expect(removed.logins).toMatchObject([
      { id: way.id, hasPassword: false, passwordSecretId: null, hasOtp: false, otpSecretId: null, notes: null }
    ])
    expect(await secretsLeft([way.passwordSecretId as string, otpSecretId])).toBe(0)
  })

  it('adds, reorders and drops ways: a way named by its id keeps what it stores, a way left out loses its secrets', async () => {
    const idServer = await server('web1')
    const made = await createUser(idServer, {
      logins: [
        { methods: ['PASSWORD'], password: PASSWORD, otp: OTP, notes: 'first' },
        { methods: ['PUBLICKEY'], password: SECOND_PASSWORD, notes: 'second' }
      ]
    })
    const [first, second] = made.logins as [Login, Login]

    const swapped = await ok<User>(UPDATE_USER, {
      id: made.id,
      input: {
        logins: [
          { id: second.id.toUpperCase(), methods: ['PUBLICKEY'] },
          { methods: ['KEYBOARD_INTERACTIVE'], otp: SECOND_OTP },
          { id: first.id, methods: ['PASSWORD'] }
        ]
      }
    })
    const added = swapped.logins[1] as Login

    expect(swapped.logins).toStrictEqual([second, added, first])
    expect(added).toMatchObject({ methods: ['KEYBOARD_INTERACTIVE'], hasPassword: false, hasOtp: true, notes: null })
    expect(await reveal(added.otpSecretId as string)).toBe(SECOND_OTP)
    expect(await reveal(second.passwordSecretId as string)).toBe(SECOND_PASSWORD)
    expect((await read(idServer)).sshUsers[0]?.logins).toStrictEqual([second, added, first])

    const dropped = await ok<User>(UPDATE_USER, {
      id: made.id,
      input: { logins: [{ id: first.id, methods: ['PASSWORD'] }] }
    })

    expect(dropped.logins).toStrictEqual([first])
    expect(await secretsLeft([second.passwordSecretId as string, added.otpSecretId as string])).toBe(0)
    expect(await secretsLeft([first.passwordSecretId as string, first.otpSecretId as string])).toBe(2)
    expect((await stored(idServer)).logins.map((login) => login.id)).toStrictEqual([first.id])
  })

  it('refuses a way that is not one of the user, and changes nothing', async () => {
    const idServer = await server('web1')
    const made = await createUser(idServer, { logins: [{ methods: ['PASSWORD'], password: PASSWORD }] })
    const other = await createUser(idServer, { username: 'other' })
    const before = await stored(idServer)

    for (const id of [other.logins[0]?.id, MISSING, 'nope']) {
      const input = { username: 'renamed', logins: [{ id, methods: ['PUBLICKEY'], password: SECOND_PASSWORD }] }

      expect(await refused(UPDATE_USER, { id: made.id, input })).toStrictEqual(['BAD_USER_INPUT'])
    }

    expect(await stored(idServer)).toStrictEqual(before)
    expect((await read(idServer)).sshUsers).toStrictEqual([made, other])
  })

  it('answers the ways and the keys of a user an update touched', async () => {
    const made = await createUser(await server('web1'), { keys: [{ kind: 'KEY', label: 'a' }] })
    const touched = await ok<User>(UPDATE_USER, { id: made.id, input: {} })

    expect(touched.keys).toStrictEqual(made.keys)
    expect(touched.logins).toStrictEqual(made.logins)
  })

  it('refuses an update to a taken name, to a blank one, and of a user that does not exist', async () => {
    const idServer = await server('web1')
    await createUser(idServer)
    const other = await createUser(idServer, { username: 'other' })
    const before = await stored(idServer)
    const taken = { username: 'deploy', logins: [{ methods: ['PASSWORD'], password: PASSWORD }] }

    expect(await refused(UPDATE_USER, { id: other.id, input: taken })).toStrictEqual(['CONFLICT'])
    expect(await stored(idServer)).toStrictEqual(before)
    expect(await refused(UPDATE_USER, { id: other.id, input: { username: null } })).toStrictEqual(['BAD_USER_INPUT'])
    expect(await refused(UPDATE_USER, { id: other.id, input: { logins: null } })).toStrictEqual(['BAD_USER_INPUT'])
    for (const id of [MISSING, 'nope']) {
      expect(await refused(UPDATE_USER, { id, input: {} })).toStrictEqual(['NOT_FOUND'])
      expect(await refused(DELETE_USER, { id })).toStrictEqual(['NOT_FOUND'])
    }
  })

  it('keeps a shell, a note and an account password: added, replaced in place, removed, gone with the user', async () => {
    const idServer = await server('web1')
    const made = await createUser(idServer, { shell: ' /bin/bash ', notes: ' the deploy account ', password: PASSWORD })
    const idSecret = made.passwordSecretId as string

    expect(made).toMatchObject({ shell: '/bin/bash', notes: 'the deploy account', hasPassword: true })
    expect(await secretRow(idSecret)).toMatchObject({ purpose: 'ssh_user.password' })
    expect(await reveal(idSecret)).toBe(PASSWORD)

    const replaced = await ok<User>(UPDATE_USER, { id: made.id, input: { password: SECOND_PASSWORD } })

    expect(replaced).toMatchObject({ shell: '/bin/bash', passwordSecretId: idSecret })
    expect(await reveal(idSecret)).toBe(SECOND_PASSWORD)

    const cleared = await ok<User>(UPDATE_USER, { id: made.id, input: { shell: null, notes: '', password: null } })

    expect(cleared).toMatchObject({ shell: null, notes: null, hasPassword: false, passwordSecretId: null })
    expect(await secretsLeft([idSecret])).toBe(0)

    const again = await ok<User>(UPDATE_USER, { id: made.id, input: { password: PASSWORD } })

    expect(await ok(DELETE_USER, { id: made.id })).toBe(true)
    expect(await secretsLeft([again.passwordSecretId as string])).toBe(0)
  })

  it('deletes a user with their keys and every secret', async () => {
    const idServer = await server('web1')
    const made = await createUser(idServer, {
      logins: [{ methods: ['PASSWORD'], password: PASSWORD }],
      keys: [{ kind: 'SECURITY_KEY', label: 'a', privateKey: PRIVATE_KEY, passphrase: PASSPHRASE, pin: PIN }]
    })
    const { secrets } = await stored(idServer)

    expect(secrets).toHaveLength(4)
    expect(await ok(DELETE_USER, { id: made.id })).toBe(true)
    expect(await stored(idServer)).toStrictEqual({ users: [], logins: [], keys: [], secrets: [] })
    expect(await secretsLeft(secrets)).toBe(0)
    expect(await refused(DELETE_USER, { id: made.id })).toStrictEqual(['NOT_FOUND'])
  })
})

describe('the keys of an SSH user', () => {
  const aUser = async () => createUser(await server('web1'))
  const createKey = (idSshUser: string, input: Record<string, unknown> = {}) =>
    ok<Key>(CREATE_KEY, { idSshUser, input: { kind: 'KEY', label: 'laptop', ...input } })

  it('adds a key to a user who exists, under a label they do not have', async () => {
    const user = await aUser()
    const made = await createKey(user.id, { publicKey: PUBLIC_KEY, privateKey: PRIVATE_KEY, passphrase: PASSPHRASE })

    expect(made).toMatchObject({ idSshUser: user.id, label: 'laptop', hasPrivateKey: true, hasPassphrase: true })
    expect(await reveal(made.privateKeySecretId as string)).toBe(STORED_PRIVATE_KEY)
    expect(await refused(CREATE_KEY, { idSshUser: user.id, input: { kind: 'KEY', label: 'laptop' } })).toStrictEqual([
      'CONFLICT'
    ])
    for (const idSshUser of [MISSING, 'nope']) {
      expect(await refused(CREATE_KEY, { idSshUser, input: { kind: 'KEY', label: 'x' } })).toStrictEqual(['NOT_FOUND'])
    }
  })

  it('adds, replaces in place and removes the private key and the passphrase of a key, and changes its texts', async () => {
    const user = await aUser()
    const made = await createKey(user.id, { publicKey: PUBLIC_KEY, location: '~/.ssh/a' })

    const added = await ok<Key>(UPDATE_KEY, {
      id: made.id,
      input: { privateKey: PRIVATE_KEY, passphrase: PASSPHRASE, label: 'desk' }
    })

    expect(added).toMatchObject({ label: 'desk', publicKey: PUBLIC_KEY, location: '~/.ssh/a', createdAt: made.createdAt })
    expect(Date.parse(added.updatedAt)).toBeGreaterThan(Date.parse(made.updatedAt))

    const replaced = await ok<Key>(UPDATE_KEY, {
      id: made.id,
      input: { privateKey: 'second made-up key', passphrase: 'second made-up passphrase' }
    })

    expect(replaced.privateKeySecretId).toBe(added.privateKeySecretId)
    expect(replaced.passphraseSecretId).toBe(added.passphraseSecretId)
    expect(await reveal(added.privateKeySecretId as string)).toBe('second made-up key\n')
    expect(await reveal(added.passphraseSecretId as string)).toBe('second made-up passphrase')

    const cleared = await ok<Key>(UPDATE_KEY, {
      id: made.id,
      input: { privateKey: null, passphrase: null, publicKey: null, location: null }
    })

    expect(cleared).toMatchObject({
      label: 'desk',
      publicKey: null,
      location: null,
      privateKeySecretId: null,
      passphraseSecretId: null
    })
    expect(await secretsLeft([added.privateKeySecretId as string, added.passphraseSecretId as string])).toBe(0)
  })

  it('keeps a PIN to a security key and a certificate to a certified one, on an update too', async () => {
    const user = await aUser()
    const security = await createKey(user.id, { kind: 'SECURITY_KEY', label: 's' })
    const certified = await createKey(user.id, { kind: 'CERTIFICATE', label: 'c' })
    const plain = await createKey(user.id, { label: 'p' })

    const pinned = await ok<Key>(UPDATE_KEY, { id: security.id, input: { pin: PIN } })

    expect(await reveal(pinned.pinSecretId as string)).toBe(PIN)
    expect(await ok(UPDATE_KEY, { id: certified.id, input: { certificate: CERTIFICATE } })).toMatchObject({
      certificate: CERTIFICATE
    })
    expect(await refused(UPDATE_KEY, { id: certified.id, input: { pin: PIN } })).toStrictEqual(['BAD_USER_INPUT'])
    expect(await refused(UPDATE_KEY, { id: security.id, input: { certificate: CERTIFICATE } })).toStrictEqual(['BAD_USER_INPUT'])
    expect(await refused(UPDATE_KEY, { id: plain.id, input: { pin: PIN } })).toStrictEqual(['BAD_USER_INPUT'])
    expect(await refused(UPDATE_KEY, { id: plain.id, input: { certificate: CERTIFICATE } })).toStrictEqual(['BAD_USER_INPUT'])
    // Clearing what a kind cannot have changes nothing, and is allowed.
    expect(await ok(UPDATE_KEY, { id: plain.id, input: { pin: null, certificate: null } })).toMatchObject({
      pinSecretId: null,
      certificate: null
    })
    expect(await ok(UPDATE_KEY, { id: security.id, input: { pin: null } })).toMatchObject({ hasPin: false })
    expect(await secretsLeft([pinned.pinSecretId as string])).toBe(0)
  })

  it('refuses a private key pasted where a public one goes, and keeps nothing of it', async () => {
    const user = await aUser()

    expect(
      await refused(CREATE_KEY, { idSshUser: user.id, input: { kind: 'KEY', label: 'a', publicKey: PRIVATE_KEY } })
    ).toStrictEqual(['BAD_USER_INPUT'])
    expect((await stored(user.idServer)).keys).toStrictEqual([])
  })

  it('refuses an update to a taken label, and of a key that does not exist', async () => {
    const user = await aUser()
    await createKey(user.id)
    const other = await createKey(user.id, { label: 'other' })

    expect(await refused(UPDATE_KEY, { id: other.id, input: { label: 'laptop' } })).toStrictEqual(['CONFLICT'])
    expect(await refused(UPDATE_KEY, { id: other.id, input: { label: null } })).toStrictEqual(['BAD_USER_INPUT'])
    for (const id of [MISSING, 'nope']) {
      expect(await refused(UPDATE_KEY, { id, input: {} })).toStrictEqual(['NOT_FOUND'])
      expect(await refused(DELETE_KEY, { id })).toStrictEqual(['NOT_FOUND'])
    }
  })

  it('deletes a key with its secrets, and no other', async () => {
    const user = await aUser()
    const made = await createKey(user.id, { privateKey: PRIVATE_KEY })
    const kept = await createKey(user.id, { label: 'kept', privateKey: PRIVATE_KEY })

    expect(await ok(DELETE_KEY, { id: made.id })).toBe(true)
    expect((await stored(user.idServer)).keys.map((key) => key.id)).toStrictEqual([kept.id])
    expect(await secretsLeft([made.privateKeySecretId as string, kept.privateKeySecretId as string])).toBe(1)
    expect(await refused(DELETE_KEY, { id: made.id })).toStrictEqual(['NOT_FOUND'])
  })
})

describe('the routes through other servers', () => {
  /** A server with an endpoint on `host` and one user, reached through `idJumpUser`. */
  async function hop(name: string, idJumpUser: string | null = null, endpoint: Record<string, unknown> = {}) {
    const idServer = await server(name)
    await setEndpoint(idServer, { host: `${name.toLowerCase()}.lan`, idJumpUser, ...endpoint })
    const user = await createUser(idServer, { username: `user-of-${name}` })

    return { idServer, name, idUser: user.id }
  }

  it('lists the hosts to pass through, the one reached directly first, each with what a command needs', async () => {
    const bastion = await hop('bastion', null, {
      port: 2200,
      knockSequence: [{ port: 7000 }],
      knockCloseSequence: [{ port: 7001, protocol: 'UDP' }],
      knockDelayMs: 100,
      knockOpenSeconds: 10
    })
    for (const input of [
      { kind: 'KEY', label: 'b', location: '~/.ssh/second' },
      { kind: 'KEY', label: 'A', location: '~/.ssh/first' },
      { kind: 'KEY', label: 'c' }
    ]) {
      await ok(CREATE_KEY, { idSshUser: bastion.idUser, input })
    }
    const inner = await hop('inner', bastion.idUser)
    const target = await hop('target', inner.idUser)

    const jumps = (await read(target.idServer)).sshEndpoint?.['jumps']

    expect(jumps).toStrictEqual([
      {
        idServer: bastion.idServer,
        serverName: 'bastion',
        idUser: bastion.idUser,
        username: 'user-of-bastion',
        host: 'bastion.lan',
        port: 2200,
        keyLocations: ['~/.ssh/first', '~/.ssh/second'],
        knockSequence: [{ port: 7000, protocol: 'TCP' }],
        knockCloseSequence: [{ port: 7001, protocol: 'UDP' }],
        knockDelayMs: 100
      },
      {
        idServer: inner.idServer,
        serverName: 'inner',
        idUser: inner.idUser,
        username: 'user-of-inner',
        host: 'inner.lan',
        port: 22,
        keyLocations: [],
        knockSequence: [],
        knockCloseSequence: [],
        knockDelayMs: null
      }
    ])
    expect((await read(bastion.idServer)).sshEndpoint?.['jumps']).toStrictEqual([])
  })

  it('offers the users whose route does not pass the server, by server name then username, and takes no other', async () => {
    const bastion = await hop('Bastion')
    const inner = await hop('inner', bastion.idUser)
    const target = await hop('target', inner.idUser)
    const apart = await hop('apart')
    const second = await createUser(apart.idServer, { username: 'Admin' })
    const unreachable = await server('no-endpoint')
    const lost = await createUser(unreachable)

    const offered = async (idServer: string) =>
      (await ok<{ idUser: string; serverName: string; username: string; datacenterName: string }[]>(JUMP_USERS, { idServer }))
        .filter((user) => user.datacenterName.startsWith(PREFIX))
        .map((user) => `${user.serverName}/${user.username}`)

    expect(await offered(inner.idServer)).toStrictEqual(['apart/Admin', 'apart/user-of-apart', 'Bastion/user-of-Bastion'])
    expect(await offered(bastion.idServer.toUpperCase())).toStrictEqual(['apart/Admin', 'apart/user-of-apart'])
    expect(await offered(unreachable)).toStrictEqual([
      'apart/Admin',
      'apart/user-of-apart',
      'Bastion/user-of-Bastion',
      'inner/user-of-inner',
      'target/user-of-target'
    ])
    expect(await refused(JUMP_USERS, { idServer: 'nope' })).toStrictEqual(['NOT_FOUND'])

    for (const [idServer, idJumpUser] of [
      [bastion.idServer, bastion.idUser],
      [bastion.idServer, inner.idUser],
      [bastion.idServer.toUpperCase(), target.idUser],
      [inner.idServer, target.idUser],
      [apart.idServer, lost.id]
    ]) {
      expect(await refused(SET_ENDPOINT, { idServer, input: { host: 'x', idJumpUser } })).toStrictEqual(['BAD_USER_INPUT'])
    }

    expect(await setEndpoint(bastion.idServer, { idJumpUser: second.id.toUpperCase() })).toMatchObject({
      idJumpUser: second.id,
      jumps: [{ idUser: second.id }]
    })
  })

  it('keeps a server, a user and an endpoint a route passes through, until the route goes another way', async () => {
    const bastion = await hop('bastion')
    const target = await hop('target', bastion.idUser)

    expect(await refused(DELETE_ENDPOINT, { idServer: bastion.idServer })).toStrictEqual(['CONFLICT'])
    expect(await refused(DELETE_USER, { id: bastion.idUser })).toStrictEqual(['CONFLICT'])
    expect(await refused(DELETE_SERVER, { id: bastion.idServer })).toStrictEqual(['CONFLICT'])
    // The server at the end of the route is free.
    expect(await ok(DELETE_ENDPOINT, { idServer: target.idServer })).toBe(true)

    expect(await ok(DELETE_ENDPOINT, { idServer: bastion.idServer })).toBe(true)
    expect(await ok(DELETE_USER, { id: bastion.idUser })).toBe(true)
    expect(await ok(DELETE_SERVER, { id: bastion.idServer })).toBe(true)
  })

  it('goes with its server: endpoint, users, keys and secrets', async () => {
    const bastion = await hop('bastion')
    const target = await hop('target', bastion.idUser)
    await ok(UPDATE_USER, { id: target.idUser, input: { logins: [{ methods: ['PASSWORD'], password: PASSWORD }] } })
    await ok(CREATE_KEY, { idSshUser: target.idUser, input: { kind: 'KEY', label: 'a', privateKey: PRIVATE_KEY } })
    const { secrets } = await stored(target.idServer)

    expect(secrets).toHaveLength(2)
    expect(await ok(DELETE_SERVER, { id: target.idServer })).toBe(true)
    expect(await stored(target.idServer)).toStrictEqual({ users: [], logins: [], keys: [], secrets: [] })
    expect(await secretsLeft(secrets)).toBe(0)
    expect(await db.selectFrom('sshAccess').select('idServer').where('idServer', '=', target.idServer).execute()).toStrictEqual(
      []
    )
    expect(await ok(DELETE_SERVER, { id: bastion.idServer })).toBe(true)
  })
})
