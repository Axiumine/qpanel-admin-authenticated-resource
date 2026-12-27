import type { Database } from '@axiumine/qpanel-common/db/schema'
import type { Kysely } from 'kysely'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { openTestDatabase } from '../support/db.mts'
import { codesOf, gql, newRunPrefix } from '../support/gql.mts'
import { type LiveService, startLiveService } from '../support/service.mts'

/**
 * Servers, the services that run on them and a subdomain created with everything at once, against the real thing: PostgreSQL as
 * `qpanel_test_app` (the unique name per datacenter, the unique endpoint index, the two checks on a service's host, the restricts,
 * the one transaction of a new subdomain) with the real master key ring file of a throwaway key, and the Redis cluster as
 * `qpanel_dev` (the session). Every datacenter, instance, domain, client and registrar carries this file's run prefix; the servers
 * go by their datacenter. A test deletes what it made. Never the `admin` row. Every password here is made up.
 */
const PREFIX = newRunPrefix()
const FAKE = 'an-obviously-made-up-password-3'
const MISSING = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000'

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

/** Deletes what this file made, children before the parents that restrict them. */
async function clean() {
  const clients = await db.selectFrom('client').select('id').where('legalName', 'like', `${PREFIX}%`).execute()

  if (clients.length > 0) {
    await db
      .deleteFrom('domain')
      .where(
        'idClient',
        'in',
        clients.map((row) => row.id)
      )
      .execute()
  }

  await db.deleteFrom('client').where('legalName', 'like', `${PREFIX}%`).execute()
  await db.deleteFrom('registrar').where('name', 'like', `${PREFIX}%`).execute()

  const instances = await db.selectFrom('dbInstance').select('id').where('name', 'like', `${PREFIX}%`).execute()

  if (instances.length > 0) {
    await db
      .deleteFrom('appDatabase')
      .where(
        'idDbInstance',
        'in',
        instances.map((row) => row.id)
      )
      .execute()
  }

  await db.deleteFrom('dbInstance').where('name', 'like', `${PREFIX}%`).execute()

  const datacenters = await db.selectFrom('datacenter').select('id').where('name', 'like', `${PREFIX}%`).execute()

  if (datacenters.length > 0) {
    await db
      .deleteFrom('server')
      .where(
        'idDatacenter',
        'in',
        datacenters.map((row) => row.id)
      )
      .execute()
  }

  await db.deleteFrom('datacenter').where('name', 'like', `${PREFIX}%`).execute()
  await db.deleteFrom('datacenterProvider').where('name', 'like', `${PREFIX}%`).execute()
}

const SERVER_FIELDS =
  'id idDatacenter datacenterName name notes publicIpv4 publicIpv6 privateIpv4 privateIpv6 floatingIps createdAt updatedAt'
const CREATE_SERVER = `mutation ($input: ServerInput!) { createServer(input: $input) { ${SERVER_FIELDS} } }`
const UPDATE_SERVER = `mutation ($id: ID!, $input: ServerUpdateInput!) { updateServer(id: $id, input: $input) { ${SERVER_FIELDS} } }`
const DELETE_SERVER = 'mutation ($id: ID!) { deleteServer(id: $id) }'
const GET_SERVER = `query ($id: ID!) { server(id: $id) { ${SERVER_FIELDS} } }`
const LIST_SERVERS = `query ($idDatacenter: ID, $idDatacenterProvider: ID, $search: String, $sort: [ServerSort!]) {
  servers(idDatacenter: $idDatacenter, idDatacenterProvider: $idDatacenterProvider, search: $search, sort: $sort) { total items { name datacenterName } }
}`
const DELETE_DATACENTER = 'mutation ($id: ID!) { deleteDatacenter(id: $id) }'
const SERVICE_FIELDS = 'id name port idServer host url version repositoryUrl server { name datacenterName }'
const CREATE_SERVICE = `mutation ($input: ServiceInput!) { createService(input: $input) { ${SERVICE_FIELDS} } }`
const UPDATE_SERVICE = `mutation ($id: ID!, $input: ServiceUpdateInput!) { updateService(id: $id, input: $input) { ${SERVICE_FIELDS} } }`
const DELETE_SERVICE = 'mutation ($id: ID!) { deleteService(id: $id) }'
const WHOLE = `id label fqdn unicodeFqdn services { ${SERVICE_FIELDS} } databaseUsers { id username databaseName hasPassword secretId }`
const CREATE_SUBDOMAIN = `mutation ($input: SubdomainInput!) { createSubdomain(input: $input) { ${WHOLE} } }`
const TREE = `query ($id: ID!) { domain(id: $id) { subdomains { label fqdn services { ${SERVICE_FIELDS} } } } }`

let counter = 0

async function datacenter(name: string): Promise<string> {
  const row = await db
    .insertInto('datacenter')
    .values({ name: `${PREFIX}${name}`, region: 'rack 1' })
    .returning('id')
    .executeTakeFirstOrThrow()

  return row.id
}

async function server(idDatacenter: string, name: string): Promise<string> {
  const answer = await gql(service, authorization, CREATE_SERVER, { input: { idDatacenter, name } })

  expect(answer.errors).toBeUndefined()

  return (answer.data?.['createServer'] as { id: string }).id
}

/** A domain with its registrar and client, inserted straight into the tables. Answers its id and its A-label name. */
async function newDomain(): Promise<{ id: string; name: string }> {
  counter += 1

  const registrar = await db
    .insertInto('registrar')
    .values({ name: `${PREFIX}registrar-${counter}` })
    .returning('id')
    .executeTakeFirstOrThrow()
  const client = await db
    .insertInto('client')
    .values({ legalName: `${PREFIX}client-${counter}` })
    .returning('id')
    .executeTakeFirstOrThrow()

  return db
    .insertInto('domain')
    .values({
      name: `${PREFIX}site-${counter}.example`,
      idRegistrar: registrar.id,
      idClient: client.id,
      expiresOn: '2031-06-30',
      priceCents: 1500
    })
    .returning(['id', 'name'])
    .executeTakeFirstOrThrow()
}

async function newSubdomain(idDomain: string, label: string): Promise<string> {
  const row = await db.insertInto('subdomain').values({ idDomain, label }).returning('id').executeTakeFirstOrThrow()

  return row.id
}

/** A MongoDB instance, an application database on it and one user of that database, without a password. */
async function databaseWithUser() {
  counter += 1

  const instance = await db
    .insertInto('dbInstance')
    .values({ engine: 'mongodb', topology: 'standalone', environments: ['testing'], name: `${PREFIX}instance-${counter}` })
    .returning('id')
    .executeTakeFirstOrThrow()
  const database = await db
    .insertInto('appDatabase')
    .values({ idDbInstance: instance.id, name: `${PREFIX}shop` })
    .returning('id')
    .executeTakeFirstOrThrow()
  const user = await db
    .insertInto('appDatabaseUser')
    .values({ idAppDatabase: database.id, username: 'existing' })
    .returning('id')
    .executeTakeFirstOrThrow()

  return { idDbInstance: instance.id, idAppDatabase: database.id, idUser: user.id }
}

const createService = (input: Record<string, unknown>) => gql(service, authorization, CREATE_SERVICE, { input })
const updateService = (id: string, input: Record<string, unknown>) => gql(service, authorization, UPDATE_SERVICE, { id, input })
const createSubdomain = (input: Record<string, unknown>) => gql(service, authorization, CREATE_SUBDOMAIN, { input })

describe('the servers of a datacenter', () => {
  it('creates a server with its texts trimmed, reads it, renames it, clears its notes and deletes it once', async () => {
    const idDatacenter = await datacenter('home')
    const created = await gql(service, authorization, CREATE_SERVER, {
      input: { idDatacenter, name: '  web1 ', notes: ' rack 3 ' }
    })
    const made = created.data?.['createServer'] as { id: string; updatedAt: string; createdAt: string }

    expect(created.errors).toBeUndefined()
    expect(made).toMatchObject({ idDatacenter, datacenterName: `${PREFIX}home`, name: 'web1', notes: 'rack 3' })
    expect((await gql(service, authorization, GET_SERVER, { id: made.id })).data).toEqual({ server: made })

    const updated = await gql(service, authorization, UPDATE_SERVER, { id: made.id, input: { name: 'web2', notes: null } })
    const after = updated.data?.['updateServer'] as { updatedAt: string }

    expect(after).toMatchObject({ name: 'web2', notes: null, createdAt: made.createdAt })
    expect(new Date(after.updatedAt).getTime()).toBeGreaterThan(new Date(made.updatedAt).getTime())
    expect((await gql(service, authorization, DELETE_SERVER, { id: made.id })).data).toEqual({ deleteServer: true })

    for (const [query, variables] of [
      [DELETE_SERVER, { id: made.id }],
      [GET_SERVER, { id: made.id }],
      [UPDATE_SERVER, { id: made.id, input: {} }]
    ] as const) {
      expect(codesOf(await gql(service, authorization, query, variables))).toEqual(['NOT_FOUND'])
    }
  })

  it('takes the day a server was created, at creation and later, keeping its time of day', async () => {
    const idDatacenter = await datacenter('created-on')
    const created = await gql(service, authorization, CREATE_SERVER, {
      input: { idDatacenter, name: 'old1', createdOn: '2020-01-31' }
    })
    const made = created.data?.['createServer'] as { id: string; createdAt: string }

    expect(created.errors).toBeUndefined()
    expect(made.createdAt.slice(0, 10)).toBe('2020-01-31')

    const updated = await gql(service, authorization, UPDATE_SERVER, { id: made.id, input: { createdOn: '2019-02-28' } })

    expect(updated.data?.['updateServer']).toMatchObject({ createdAt: `2019-02-28${made.createdAt.slice(10)}` })
  })

  it('keeps the address lists of a server, canonical and in order, replaces the ones a patch names and empties them', async () => {
    const idDatacenter = await datacenter('home')
    const created = await gql(service, authorization, CREATE_SERVER, {
      input: {
        idDatacenter,
        name: 'web1',
        publicIpv4: ['203.0.113.5', '203.0.113.4'],
        publicIpv6: ['2001:0DB8:0000::0005', '2001:DB8:C015:3025::/64'],
        privateIpv4: ['10.0.0.5'],
        floatingIps: ['203.0.113.9', '::ffff:192.0.2.1']
      }
    })
    const made = created.data?.['createServer'] as { id: string }

    expect(created.errors).toBeUndefined()
    expect(made).toMatchObject({
      publicIpv4: ['203.0.113.5', '203.0.113.4'],
      publicIpv6: ['2001:db8::5', '2001:db8:c015:3025::/64'],
      privateIpv4: ['10.0.0.5'],
      privateIpv6: [],
      floatingIps: ['203.0.113.9', '::ffff:192.0.2.1']
    })

    const updated = await gql(service, authorization, UPDATE_SERVER, {
      id: made.id,
      input: { publicIpv4: null, privateIpv6: ['fd00::1'], floatingIps: [] }
    })

    expect(updated.data?.['updateServer']).toMatchObject({
      publicIpv4: [],
      publicIpv6: ['2001:db8::5', '2001:db8:c015:3025::/64'],
      privateIpv4: ['10.0.0.5'],
      privateIpv6: ['fd00::1'],
      floatingIps: []
    })
  })

  it('keeps a name unique within its datacenter, in any case, and takes it in another', async () => {
    const home = await datacenter('home')
    const cloud = await datacenter('cloud')

    await server(home, 'web1')

    const second = await server(home, 'web2')

    await server(cloud, 'web1')

    expect(codesOf(await gql(service, authorization, CREATE_SERVER, { input: { idDatacenter: home, name: 'WEB1' } }))).toEqual([
      'CONFLICT'
    ])
    expect(codesOf(await gql(service, authorization, UPDATE_SERVER, { id: second, input: { name: 'Web1' } }))).toEqual([
      'CONFLICT'
    ])
    expect(service.reported).toEqual([])
  })

  it('answers NOT_FOUND for a datacenter that is not there', async () => {
    expect(
      codesOf(await gql(service, authorization, CREATE_SERVER, { input: { idDatacenter: MISSING, name: 'web1' } }))
    ).toEqual(['NOT_FOUND'])
  })

  it('lists the servers of one datacenter, or of all by datacenter and name, and searches both names', async () => {
    const alpha = await datacenter('alpha')
    const beta = await datacenter('beta')

    await server(beta, 'db1')
    await server(alpha, 'Web2')
    await server(alpha, 'web1')

    const names = async (variables: Record<string, unknown>) => {
      const answer = await gql(service, authorization, LIST_SERVERS, variables)
      const page = answer.data?.['servers'] as { total: number; items: { name: string; datacenterName: string }[] }

      return { total: page.total, items: page.items.map((item) => `${item.datacenterName.slice(PREFIX.length)}/${item.name}`) }
    }

    expect(await names({ search: PREFIX })).toEqual({ total: 3, items: ['alpha/web1', 'alpha/Web2', 'beta/db1'] })
    expect(await names({ search: PREFIX, sort: [{ field: 'NAME', direction: 'DESC' }] })).toEqual({
      total: 3,
      items: ['alpha/Web2', 'alpha/web1', 'beta/db1']
    })
    expect(await names({ idDatacenter: beta })).toEqual({ total: 1, items: ['beta/db1'] })
    expect(await names({ idDatacenter: alpha, search: 'WEB2' })).toEqual({ total: 1, items: ['alpha/Web2'] })
    expect(await names({ idDatacenter: MISSING })).toEqual({ total: 0, items: [] })

    const provider = await db
      .insertInto('datacenterProvider')
      .values({ name: `${PREFIX}hetzner` })
      .returning('id')
      .executeTakeFirstOrThrow()

    await db.updateTable('datacenter').set({ idDatacenterProvider: provider.id }).where('id', 'in', [alpha, beta]).execute()
    await server(await datacenter('gamma'), 'web9')

    expect(await names({ idDatacenterProvider: provider.id })).toEqual({
      total: 3,
      items: ['alpha/web1', 'alpha/Web2', 'beta/db1']
    })
    expect(await names({ idDatacenterProvider: MISSING })).toEqual({ total: 0, items: [] })
  })

  it('does not delete a datacenter that still has a server', async () => {
    const idDatacenter = await datacenter('home')
    const id = await server(idDatacenter, 'web1')

    expect(codesOf(await gql(service, authorization, DELETE_DATACENTER, { id: idDatacenter }))).toEqual(['CONFLICT'])
    await gql(service, authorization, DELETE_SERVER, { id })
    expect((await gql(service, authorization, DELETE_DATACENTER, { id: idDatacenter })).errors).toBeUndefined()
    expect(service.reported).toEqual([])
  })
})

describe('a service on a server', () => {
  /** A subdomain and two servers of one datacenter. */
  async function scene() {
    const idDatacenter = await datacenter('home')
    const web = await server(idDatacenter, 'web1')
    const other = await server(idDatacenter, 'web2')
    const domain = await newDomain()

    return { web, other, domain, idSubdomain: await newSubdomain(domain.id, 'api') }
  }

  it('stores the address in canonical form, answers the server with it and reads both through the tree', async () => {
    const { web, domain, idSubdomain } = await scene()
    const answer = await createService({ idSubdomain, name: 'a', port: 443, idServer: web, host: ' FE80:0:0:0:0:0:0:1 ' })
    const local = await createService({ idSubdomain, name: 'b', port: 5432, idServer: web, host: 'LocalHost' })
    const onWeb = { name: 'web1', datacenterName: `${PREFIX}home` }

    expect(answer.data?.['createService']).toMatchObject({ idServer: web, host: 'fe80::1', server: onWeb })
    expect(local.data?.['createService']).toMatchObject({ idServer: web, host: 'localhost' })
    expect((await gql(service, authorization, TREE, { id: domain.id })).data?.['domain']).toMatchObject({
      subdomains: [
        {
          services: [
            { name: 'a', host: 'fe80::1', server: onWeb },
            { name: 'b', host: 'localhost', server: onWeb }
          ]
        }
      ]
    })
  })

  it('keeps server, address and port unique, with localhost as 127.0.0.1 and one IPv6 address however it is written', async () => {
    const { web, other, idSubdomain } = await scene()
    const taken = [
      { name: 'v4', port: 80, idServer: web, host: '127.0.0.1' },
      { name: 'v6', port: 80, idServer: web, host: '2001:db8::1' }
    ]

    for (const input of taken) expect((await createService({ idSubdomain, ...input })).errors).toBeUndefined()

    for (const [label, input] of [
      ['localhost', { port: 80, idServer: web, host: 'localhost' }],
      ['the long form', { port: 80, idServer: web, host: '2001:0DB8:0000::0001' }]
    ] as const) {
      expect(codesOf(await createService({ idSubdomain, name: label, ...input })), label).toEqual(['CONFLICT'])
    }

    for (const [label, input] of [
      ['another port', { port: 81, idServer: web, host: 'localhost' }],
      ['another server', { port: 80, idServer: other, host: 'localhost' }],
      ['no port', { idServer: web, host: '127.0.0.1' }],
      ['no port again', { idServer: web, host: '127.0.0.1' }],
      ['no host', { port: 80, idServer: web }],
      ['no host again', { port: 80, idServer: web }]
    ] as const) {
      expect((await createService({ idSubdomain, name: label, ...input })).errors, label).toBeUndefined()
    }

    expect(service.reported).toEqual([])
  })

  it('keeps the address, the version and the repository through a create, an update and a tree read, and clears them', async () => {
    const { idSubdomain, domain } = await scene()
    const given = {
      url: ' https://app.example.test:8443/login?next=%2F ',
      version: '2.4.1',
      repositoryUrl: 'ssh://git@example.test:2222/acme/app.git'
    }
    const stored = { ...given, url: given.url.trim() }
    const made = await createService({ idSubdomain, name: 'app', ...given })

    expect(made.errors).toBeUndefined()
    expect(made.data?.['createService']).toMatchObject(stored)

    const tree = await gql(service, authorization, TREE, { id: domain.id })

    expect(tree.data).toMatchObject({ domain: { subdomains: [{ services: [stored] }] } })

    const { id } = made.data?.['createService'] as { id: string }
    const moved = await updateService(id, { repositoryUrl: 'git@example.test:acme/app.git', version: null })

    expect(moved.data?.['updateService']).toMatchObject({
      url: stored.url,
      version: null,
      repositoryUrl: 'git@example.test:acme/app.git'
    })
    expect(codesOf(await updateService(id, { url: 'https://admin@example.test' }))).toEqual(['BAD_USER_INPUT'])
  })

  it('takes a host only with a server, also when only the row can tell', async () => {
    const { web, idSubdomain } = await scene()

    expect(codesOf(await createService({ idSubdomain, name: 'x', host: '10.0.0.1' }))).toEqual(['BAD_USER_INPUT'])

    const bare = await createService({ idSubdomain, name: 'bare' })
    const id = (bare.data?.['createService'] as { id: string }).id

    expect(codesOf(await updateService(id, { host: '10.0.0.1' }))).toEqual(['BAD_USER_INPUT'])
    expect((await updateService(id, { idServer: web })).errors).toBeUndefined()
    expect((await updateService(id, { host: '10.0.0.1' })).data?.['updateService']).toMatchObject({
      idServer: web,
      host: '10.0.0.1'
    })
    expect(codesOf(await updateService(id, { idServer: null }))).toEqual(['BAD_USER_INPUT'])
    expect((await updateService(id, { idServer: null, host: null })).data?.['updateService']).toMatchObject({
      idServer: null,
      host: null,
      server: null
    })
    expect(service.reported).toEqual([])
  })

  it('refuses a server that is not there, and does not delete one a service runs on', async () => {
    const { web, idSubdomain } = await scene()

    expect(codesOf(await createService({ idSubdomain, name: 'x', idServer: MISSING }))).toEqual(['BAD_USER_INPUT'])

    const made = await createService({ idSubdomain, name: 'y', idServer: web })
    const id = (made.data?.['createService'] as { id: string }).id

    expect(codesOf(await updateService(id, { idServer: MISSING }))).toEqual(['BAD_USER_INPUT'])
    expect(codesOf(await gql(service, authorization, DELETE_SERVER, { id: web }))).toEqual(['CONFLICT'])
    await gql(service, authorization, DELETE_SERVICE, { id })
    expect((await gql(service, authorization, DELETE_SERVER, { id: web })).errors).toBeUndefined()
    expect(service.reported).toEqual([])
  })
})

describe('a subdomain given everything at once', () => {
  async function scene() {
    const web = await server(await datacenter('home'), 'web1')

    return { web, domain: await newDomain(), ...(await databaseWithUser()) }
  }

  /** What exists of the domain's subdomains and of the instance's databases and users. */
  async function written(idDomain: string, idDbInstance: string) {
    const subdomains = await db.selectFrom('subdomain').select('label').where('idDomain', '=', idDomain).execute()
    const databases = await db
      .selectFrom('appDatabase')
      .select('name')
      .where('idDbInstance', '=', idDbInstance)
      .orderBy('name')
      .execute()
    const users = await db
      .selectFrom('appDatabaseUser')
      .innerJoin('appDatabase', 'appDatabase.id', 'appDatabaseUser.idAppDatabase')
      .select('appDatabaseUser.username')
      .where('appDatabase.idDbInstance', '=', idDbInstance)
      .orderBy('appDatabaseUser.username')
      .execute()

    return {
      subdomains: subdomains.map((row) => row.label),
      databases: databases.map((row) => row.name.slice(PREFIX.length)),
      users: users.map((row) => row.username)
    }
  }

  it('writes the domain itself with its services, an existing user, and new users in an existing and a new database', async () => {
    const { web, domain, idDbInstance, idAppDatabase, idUser } = await scene()
    const answer = await createSubdomain({
      idDomain: domain.id,
      label: '@',
      services: [
        { name: 'web', port: 443, idServer: web, host: 'localhost' },
        { name: 'ssh', port: 22 }
      ],
      idAppDatabaseUsers: [idUser, idUser.toUpperCase()],
      newDatabaseUsers: [
        { idAppDatabase, username: 'reader' },
        { newDatabase: { idDbInstance, name: `${PREFIX}orders` }, username: 'writer', password: FAKE }
      ]
    })
    const made = answer.data?.['createSubdomain'] as {
      databaseUsers: { username: string; hasPassword: boolean; secretId: string | null }[]
    }

    expect(answer.errors).toBeUndefined()
    expect(made).toMatchObject({
      label: '@',
      fqdn: domain.name,
      unicodeFqdn: domain.name,
      services: [
        { name: 'ssh', port: 22, server: null, host: null },
        { name: 'web', port: 443, host: 'localhost', server: { name: 'web1' } }
      ]
    })
    expect(made.databaseUsers.map((user) => [user.username, user.hasPassword]).sort()).toEqual([
      ['existing', false],
      ['reader', false],
      ['writer', true]
    ])
    expect(await written(domain.id, idDbInstance)).toEqual({
      subdomains: ['@'],
      databases: ['orders', 'shop'],
      users: ['existing', 'reader', 'writer']
    })

    const secretId = made.databaseUsers.find((user) => user.username === 'writer')?.secretId
    const revealed = await gql(service, authorization, 'mutation ($id: ID!) { revealSecret(id: $id) }', { id: secretId })

    expect(revealed.data).toEqual({ revealSecret: FAKE })
    expect(codesOf(await createSubdomain({ idDomain: domain.id, label: '@' }))).toEqual(['CONFLICT'])
    expect(service.reported).toEqual([])
  })

  it('leaves nothing behind when the last write is refused', async () => {
    const { web, domain, idDbInstance, idAppDatabase, idUser } = await scene()
    const answer = await createSubdomain({
      idDomain: domain.id,
      label: 'shop',
      services: [{ name: 'web', port: 443, idServer: web, host: '10.0.0.1' }],
      idAppDatabaseUsers: [idUser],
      newDatabaseUsers: [
        { newDatabase: { idDbInstance, name: `${PREFIX}orders` }, username: 'writer', password: FAKE },
        { idAppDatabase, username: 'existing', password: FAKE }
      ]
    })

    expect(codesOf(answer)).toEqual(['CONFLICT'])
    expect(await written(domain.id, idDbInstance)).toEqual({ subdomains: [], databases: ['shop'], users: ['existing'] })
    expect(await db.selectFrom('service').select('id').where('idServer', '=', web).execute()).toEqual([])
    expect(service.reported).toEqual([])
  })

  it('refuses one endpoint named twice, and an id that names nothing, and writes nothing', async () => {
    const { web, domain, idDbInstance } = await scene()
    const endpoint = { port: 80, idServer: web }

    expect(
      codesOf(
        await createSubdomain({
          idDomain: domain.id,
          label: 'twice',
          services: [
            { name: 'a', host: 'localhost', ...endpoint },
            { name: 'b', host: '127.0.0.1', ...endpoint }
          ]
        })
      )
    ).toEqual(['CONFLICT'])

    for (const [label, contents] of [
      ['a server', { services: [{ name: 'a', idServer: MISSING }] }],
      ['a user', { idAppDatabaseUsers: [MISSING] }],
      ['a database', { newDatabaseUsers: [{ idAppDatabase: MISSING, username: 'u' }] }],
      ['an instance', { newDatabaseUsers: [{ newDatabase: { idDbInstance: MISSING, name: 'x' }, username: 'u' }] }]
    ] as const) {
      expect(codesOf(await createSubdomain({ idDomain: domain.id, label: 'none', ...contents })), label).toEqual([
        'BAD_USER_INPUT'
      ])
    }

    expect(await written(domain.id, idDbInstance)).toEqual({ subdomains: [], databases: ['shop'], users: ['existing'] })
    expect(service.reported).toEqual([])
  })
})
