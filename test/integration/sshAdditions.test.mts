import type { Database } from '@axiumine/qpanel-common/db/schema'
import type { Kysely } from 'kysely'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { openTestDatabase } from '../support/db.mts'
import { codesOf, gql, newRunPrefix } from '../support/gql.mts'
import { type LiveService, startLiveService } from '../support/service.mts'

/**
 * The other addresses, the host keys and the shared identities against the real thing: the checks, the unique names, the
 * cascades, the restrict of an identity in use and the trigger that deletes its secrets. Every datacenter and identity carries
 * this file's run prefix. Every key and password here is made up.
 */
const PREFIX = newRunPrefix()
const MISSING = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000'
const PRIVATE_KEY = '-----BEGIN MADE UP-----\nnot a key at all\n-----END MADE UP-----\n'
const PASSPHRASE = 'an-obviously-made-up-passphrase'

/** A host key line that is what it says: the base64 opens with the length and the name of its type. */
function hostKey(type: string, ...parts: string[]): string {
  const fields = [type, ...parts].map((text) => {
    const length = Buffer.alloc(4)

    length.writeUInt32BE(text.length)

    return Buffer.concat([length, Buffer.from(text)])
  })

  return `${type} ${Buffer.concat(fields).toString('base64')}`
}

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

/** Deletes what this file made: the routes, then the servers (their users drop the links), then the identities. */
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
  await db.deleteFrom('sshIdentity').where('label', 'like', `${PREFIX}%`).execute()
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

/** A server, with an SSH endpoint reached through `idJumpUser` unless `bare`. */
async function server(name: string, options: { bare?: boolean; idJumpUser?: string } = {}): Promise<string> {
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

  if (options.bare !== true) {
    await ok(
      'mutation ($idServer: ID!, $input: SshEndpointInput!) { setSshEndpoint(idServer: $idServer, input: $input) { idServer } }',
      { idServer: row.id, input: { host: `${name}.lan`, idJumpUser: options.idJumpUser ?? null } }
    )
  }

  return row.id
}

async function user(idServer: string, username = 'deploy'): Promise<string> {
  const made = await ok<{ id: string }>('mutation ($input: SshUserInput!) { createSshUser(input: $input) { id } }', {
    input: { idServer, username, logins: [{ methods: ['PUBLICKEY', 'GSSAPI_WITH_MIC'] }] }
  })

  return made.id
}

const SET_ADDRESSES = `mutation ($idServer: ID!, $addresses: [SshAddressInput!]!) {
  setSshAddresses(idServer: $idServer, addresses: $addresses) { label host port }
}`
const ADD_HOST_KEY = `mutation ($idServer: ID!, $publicKey: String!) {
  addSshHostKey(idServer: $idServer, publicKey: $publicKey) { id publicKey keyType fingerprint }
}`
const DELETE_HOST_KEY = 'mutation ($id: ID!) { deleteSshHostKey(id: $id) }'
const IDENTITY = 'id label userCount hasPrivateKey privateKeySecretId hasPassphrase passphraseSecretId location'
const CREATE_IDENTITY = `mutation ($input: SshKeyInput!) { createSshIdentity(input: $input) { ${IDENTITY} } }`
const UPDATE_IDENTITY = `mutation ($id: ID!, $input: SshKeyUpdateInput!) { updateSshIdentity(id: $id, input: $input) { ${IDENTITY} } }`
const DELETE_IDENTITY = 'mutation ($id: ID!) { deleteSshIdentity(id: $id) }'
const SET_IDENTITIES = `mutation ($idSshUser: ID!, $idIdentities: [ID!]!) {
  setSshUserIdentities(idSshUser: $idSshUser, idIdentities: $idIdentities) { identities { label userCount } }
}`
const LIST = `query ($search: String, $limit: Int, $offset: Int) {
  sshIdentities(search: $search, limit: $limit, offset: $offset) { items { label userCount } total }
}`
const SERVER = `query ($id: ID!) { server(id: $id) {
  sshAddresses { label host port } sshHostKeys { publicKey keyType } sshUsers { identities { label } }
  sshEndpoint { jumps { keyLocations } }
} }`

interface Identity {
  id: string
  label: string
  userCount: number
  privateKeySecretId: string | null
  passphraseSecretId: string | null
}

const identity = (label: string, input: Record<string, unknown> = {}) =>
  ok<Identity>(CREATE_IDENTITY, { input: { kind: 'KEY', label: `${PREFIX}${label}`, ...input } })

async function secrets(ids: readonly (string | null)[]) {
  return await db
    .selectFrom('secret')
    .select(['id', 'purpose'])
    .where(
      'id',
      'in',
      ids.filter((id) => id !== null)
    )
    .orderBy('purpose')
    .execute()
}

describe('the other addresses of a server', () => {
  it('are kept in their order, written whole over the list there was, and go with the endpoint', async () => {
    const idServer = await server('web1')
    const first = [
      { label: 'vpn', host: '10.0.0.1', port: 2222 },
      { label: 'lan', host: 'web1.internal', port: 22 }
    ]

    expect(await ok(SET_ADDRESSES, { idServer, addresses: first })).toStrictEqual(first)

    const second = [first[1], first[0], { label: 'v6', host: '2001:db8::1', port: 22 }]

    expect(await ok(SET_ADDRESSES, { idServer, addresses: second })).toStrictEqual(second)
    expect((await ok<{ sshAddresses: unknown }>(SERVER, { id: idServer })).sshAddresses).toStrictEqual(second)

    await ok('mutation ($idServer: ID!) { deleteSshEndpoint(idServer: $idServer) }', { idServer })
    expect((await ok<{ sshAddresses: unknown }>(SERVER, { id: idServer })).sshAddresses).toStrictEqual([])
  })

  it('need an endpoint, and a label each their own: a refused list changes nothing', async () => {
    const bare = await server('bare', { bare: true })
    const idServer = await server('web1')
    const kept = [{ label: 'vpn', host: '10.0.0.1', port: 22 }]

    expect(await refused(SET_ADDRESSES, { idServer: bare, addresses: [] })).toStrictEqual(['NOT_FOUND'])
    expect(await refused(SET_ADDRESSES, { idServer: MISSING, addresses: [] })).toStrictEqual(['NOT_FOUND'])
    await ok(SET_ADDRESSES, { idServer, addresses: kept })
    expect(await refused(SET_ADDRESSES, { idServer, addresses: [kept[0], kept[0]] })).toStrictEqual(['CONFLICT'])
    expect((await ok<{ sshAddresses: unknown }>(SERVER, { id: idServer })).sshAddresses).toStrictEqual(kept)
  })
})

describe('the host keys of a server', () => {
  it('are added once each, without their comment, and deleted by id', async () => {
    const idServer = await server('web1', { bare: true })
    const first = hostKey('ssh-ed25519', 'the first made up key')
    const second = hostKey('ssh-rsa', 'e', 'the second made up key')
    const added = await ok<{ id: string; publicKey: string; keyType: string }>(ADD_HOST_KEY, {
      idServer,
      publicKey: `${first} root@web1`
    })

    expect(added).toMatchObject({ publicKey: first, keyType: 'ssh-ed25519' })
    await ok(ADD_HOST_KEY, { idServer, publicKey: second })
    expect(await refused(ADD_HOST_KEY, { idServer, publicKey: first })).toStrictEqual(['CONFLICT'])
    expect(await refused(ADD_HOST_KEY, { idServer: MISSING, publicKey: first })).toStrictEqual(['NOT_FOUND'])
    expect((await ok<{ sshHostKeys: unknown }>(SERVER, { id: idServer })).sshHostKeys).toStrictEqual([
      { publicKey: first, keyType: 'ssh-ed25519' },
      { publicKey: second, keyType: 'ssh-rsa' }
    ])

    expect(await ok(DELETE_HOST_KEY, { id: added.id })).toBe(true)
    expect(await refused(DELETE_HOST_KEY, { id: added.id })).toStrictEqual(['NOT_FOUND'])
  })
})

describe('the shared identities', () => {
  it('store each secret for its purpose, replace and remove one, and lose them all when deleted', async () => {
    const made = await identity('team', { privateKey: PRIVATE_KEY, passphrase: PASSPHRASE })
    const ids = [made.privateKeySecretId, made.passphraseSecretId]

    expect(await secrets(ids)).toStrictEqual([
      { id: made.passphraseSecretId, purpose: 'ssh_identity.passphrase' },
      { id: made.privateKeySecretId, purpose: 'ssh_identity.private_key' }
    ])
    expect(await ok('mutation ($id: ID!) { revealSecret(id: $id) }', { id: made.passphraseSecretId })).toBe(PASSPHRASE)

    const changed = await ok<Identity>(UPDATE_IDENTITY, { id: made.id, input: { passphrase: null } })

    expect(changed).toMatchObject({ privateKeySecretId: made.privateKeySecretId, passphraseSecretId: null })
    expect(await ok(DELETE_IDENTITY, { id: made.id })).toBe(true)
    expect(await secrets(ids)).toStrictEqual([])
    expect(await refused(DELETE_IDENTITY, { id: made.id })).toStrictEqual(['NOT_FOUND'])
  })

  it('have a label of their own, and a refused one leaves no secret', async () => {
    await identity('team')
    const count = async () =>
      (await db.selectFrom('secret').select('id').where('purpose', '=', 'ssh_identity.pin').execute()).length
    const before = await count()

    expect(
      await refused(CREATE_IDENTITY, { input: { kind: 'SECURITY_KEY', label: `${PREFIX}team`, pin: '0000' } })
    ).toStrictEqual(['CONFLICT'])
    expect(await count()).toBe(before)
  })

  it('are listed by label, ignoring case, with their users, searched and paged', async () => {
    const idServer = await server('web1')
    const idUser = await user(idServer)
    const second = await identity('b')
    await identity('A')
    await identity('c')
    await ok(SET_IDENTITIES, { idSshUser: idUser, idIdentities: [second.id] })

    expect(await ok(LIST, { search: PREFIX, limit: 2, offset: 0 })).toStrictEqual({
      items: [
        { label: `${PREFIX}A`, userCount: 0 },
        { label: `${PREFIX}b`, userCount: 1 }
      ],
      total: 3
    })
  })

  it('are given to users and taken away, are not deleted while one has them, and outlive the server', async () => {
    const jumpServer = await server('bastion')
    const jumpUser = await user(jumpServer)
    const target = await server('target', { idJumpUser: jumpUser })
    const shared = await identity('shared', { location: '~/.ssh/shared' })
    const other = await identity('other')

    expect(await ok(SET_IDENTITIES, { idSshUser: jumpUser, idIdentities: [shared.id, other.id] })).toStrictEqual({
      identities: [
        { label: `${PREFIX}other`, userCount: 1 },
        { label: `${PREFIX}shared`, userCount: 1 }
      ]
    })
    expect((await ok<{ sshEndpoint: unknown }>(SERVER, { id: target })).sshEndpoint).toStrictEqual({
      jumps: [{ keyLocations: ['~/.ssh/shared'] }]
    })
    expect(await refused(SET_IDENTITIES, { idSshUser: jumpUser, idIdentities: [MISSING] })).toStrictEqual(['BAD_USER_INPUT'])
    expect(await refused(SET_IDENTITIES, { idSshUser: MISSING, idIdentities: [] })).toStrictEqual(['NOT_FOUND'])
    expect(await refused(DELETE_IDENTITY, { id: shared.id })).toStrictEqual(['CONFLICT'])

    await ok(SET_IDENTITIES, { idSshUser: jumpUser, idIdentities: [other.id] })
    expect(await ok(DELETE_IDENTITY, { id: shared.id })).toBe(true)

    await ok('mutation ($idServer: ID!) { deleteSshEndpoint(idServer: $idServer) }', { idServer: target })
    await db.deleteFrom('sshAccess').where('idServer', '=', jumpServer).execute()
    await db.deleteFrom('server').where('id', '=', jumpServer).execute()
    expect(
      (await ok<{ userCount: number }>('query ($id: ID!) { sshIdentity(id: $id) { userCount } }', { id: other.id })).userCount
    ).toBe(0)
  })
})
