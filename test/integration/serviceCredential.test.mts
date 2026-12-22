import type { Database } from '@axiumine/qpanel-common/db/schema'
import type { Kysely } from 'kysely'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { openTestDatabase } from '../support/db.mts'
import { codesOf, gql, newRunPrefix } from '../support/gql.mts'
import { type LiveService, startLiveService } from '../support/service.mts'

/**
 * The credentials of a service against the real thing: the label unique on its service, the check of the address, the cascade
 * from the domain down and the trigger that deletes the secret. Every password here is made up.
 */
const PREFIX = newRunPrefix()
const MISSING = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000'
const PASSWORD = 'an-obviously-made-up-panel-password'
const SECOND = 'a-second-obviously-made-up-panel-password'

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
}

const run = (query: string, variables: Record<string, unknown>) => gql(service, authorization, query, variables)

async function ok<T>(query: string, variables: Record<string, unknown>): Promise<T> {
  const answer = await run(query, variables)

  expect(answer.errors).toBeUndefined()

  return Object.values(answer.data ?? {})[0] as T
}

const refused = async (query: string, variables: Record<string, unknown>) => codesOf(await run(query, variables))

let counter = 0

/** A domain with one subdomain and one service on it. */
async function newService(): Promise<{ idDomain: string; idService: string }> {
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
  const domain = await db
    .insertInto('domain')
    .values({
      name: `${PREFIX}site-${counter}.example`,
      idRegistrar: registrar.id,
      idClient: client.id,
      expiresOn: '2031-06-30',
      priceCents: 1500
    })
    .returning('id')
    .executeTakeFirstOrThrow()
  const subdomain = await ok<{ id: string }>('mutation ($input: SubdomainInput!) { createSubdomain(input: $input) { id } }', {
    input: { idDomain: domain.id, label: 'www' }
  })
  const made = await ok<{ id: string }>('mutation ($input: ServiceInput!) { createService(input: $input) { id } }', {
    input: { idSubdomain: subdomain.id, name: 'panel' }
  })

  return { idDomain: domain.id, idService: made.id }
}

const FIELDS = 'id kind label url username secretId notes'
const CREATE = `mutation ($idService: ID!, $input: ServiceCredentialInput!) { createServiceCredential(idService: $idService, input: $input) { ${FIELDS} } }`
const UPDATE = `mutation ($id: ID!, $input: ServiceCredentialUpdateInput!) { updateServiceCredential(id: $id, input: $input) { ${FIELDS} } }`
const DELETE = 'mutation ($id: ID!) { deleteServiceCredential(id: $id) }'
const TREE = 'query ($id: ID!) { domain(id: $id) { subdomains { services { credentials { label } } } } }'
const REVEAL = 'mutation ($id: ID!) { revealSecret(id: $id) }'

interface Credential {
  id: string
  secretId: string
}

const create = (idService: string, label: string, input: Record<string, unknown> = {}) =>
  ok<Credential>(CREATE, { idService, input: { kind: 'CONTROL_PANEL', label, secret: PASSWORD, ...input } })

const secret = (id: string) => db.selectFrom('secret').select('purpose').where('id', '=', id).executeTakeFirst()

const secretCount = async () =>
  (await db.selectFrom('secret').select('id').where('purpose', '=', 'service_credential.secret').execute()).length

describe('the credentials of a service', () => {
  it('are stored encrypted, changed in place, listed with the tree by label and deleted with their secret', async () => {
    const { idDomain, idService } = await newService()
    const panel = await create(idService, 'panel', { url: 'https://panel.example.test/', username: 'admin' })
    await create(idService, 'API', { kind: 'API_KEY' })

    expect(await secret(panel.secretId)).toStrictEqual({ purpose: 'service_credential.secret' })
    expect(await ok(REVEAL, { id: panel.secretId })).toBe(PASSWORD)

    const changed = await ok<Credential>(UPDATE, { id: panel.id, input: { url: null, secret: SECOND } })

    expect(changed).toMatchObject({ secretId: panel.secretId, url: null, username: 'admin' })
    expect(await ok(REVEAL, { id: panel.secretId })).toBe(SECOND)
    expect(await ok(TREE, { id: idDomain })).toStrictEqual({
      subdomains: [{ services: [{ credentials: [{ label: 'API' }, { label: 'panel' }] }] }]
    })

    expect(await ok(DELETE, { id: panel.id })).toBe(true)
    expect(await secret(panel.secretId)).toBeUndefined()
    expect(await refused(DELETE, { id: panel.id })).toStrictEqual(['NOT_FOUND'])
  })

  it('have a label of their own on their service, and a refused write leaves no secret', async () => {
    const { idService } = await newService()
    await create(idService, 'panel')
    const before = await secretCount()

    expect(await refused(CREATE, { idService, input: { kind: 'FTP', label: 'panel', secret: PASSWORD } })).toStrictEqual([
      'CONFLICT'
    ])
    expect(await refused(CREATE, { idService: MISSING, input: { kind: 'FTP', label: 'x', secret: PASSWORD } })).toStrictEqual([
      'NOT_FOUND'
    ])
    expect(await secretCount()).toBe(before)
  })

  it('takes an address of each scheme the database takes', async () => {
    const { idService } = await newService()

    for (const [index, url] of [
      'http://h',
      'https://h:8443/a?b#c',
      'ftp://h/pub',
      'ftps://h',
      'sftp://[2001:db8::1]:22'
    ].entries()) {
      expect(await create(idService, `${index}`, { url })).toMatchObject({ url })
    }
  })

  it('go with the domain, secrets included', async () => {
    const { idDomain, idService } = await newService()
    const panel = await create(idService, 'panel')

    await ok('mutation ($id: ID!) { deleteDomain(id: $id) }', { id: idDomain })

    expect(await secret(panel.secretId)).toBeUndefined()
  })
})
