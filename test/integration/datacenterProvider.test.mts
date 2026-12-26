import type { Database } from '@axiumine/qpanel-common/db/schema'
import type { Kysely } from 'kysely'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { openTestDatabase } from '../support/db.mts'
import { codesOf, gql, newRunPrefix, pngBytes } from '../support/gql.mts'
import { type LiveService, startLiveService } from '../support/service.mts'
import { FAKE, OTHER_FAKE } from '../support/vault.mts'

/**
 * The datacenter provider operations against the real thing: PostgreSQL as `qpanel_test_app` (the unique name ignoring case, the
 * address check, the trigger that deletes a password with its provider) and the Redis cluster as `qpanel_dev` (the session).
 * Every row carries this file's run prefix in its name, and a test deletes what it made. Never the `admin` row.
 */
const PREFIX = newRunPrefix()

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
  await db.deleteFrom('datacenterProvider').where('name', 'like', `${PREFIX}%`).execute()
}

const FIELDS = 'id name websiteUrl username hasPassword secretId logoDataUrl color createdAt updatedAt'
const CREATE = `mutation ($input: DatacenterProviderInput!) { createDatacenterProvider(input: $input) { ${FIELDS} } }`
const UPDATE = `mutation ($id: ID!, $input: DatacenterProviderUpdateInput!) { updateDatacenterProvider(id: $id, input: $input) { ${FIELDS} } }`
const DELETE = 'mutation ($id: ID!) { deleteDatacenterProvider(id: $id) }'
const REVEAL = 'mutation ($id: ID!) { revealSecret(id: $id) }'
const LIST = `query ($search: String, $sort: [DatacenterProviderSort!]) {
  datacenterProviders(search: $search, sort: $sort) { total items { name } }
}`

interface Provider {
  id: string
  name: string
  secretId: string | null
  hasPassword: boolean
}

async function create(name: string, input: Record<string, unknown> = {}): Promise<Provider> {
  const answer = await gql(service, authorization, CREATE, { input: { name: `${PREFIX}${name}`, ...input } })

  expect(answer.errors).toBeUndefined()

  return answer.data?.['createDatacenterProvider'] as Provider
}

const secretRow = async (id: string) => await db.selectFrom('secret').selectAll().where('id', '=', id).executeTakeFirst()

describe('datacenter providers', () => {
  it('creates one with a name alone', async () => {
    expect(await create('Bare')).toMatchObject({
      name: `${PREFIX}Bare`,
      websiteUrl: null,
      username: null,
      hasPassword: false,
      secretId: null
    })
  })

  it('stores the password encrypted, reveals it, replaces it in place, removes it, and deletes it with its provider', async () => {
    const provider = await create('Vault', { websiteUrl: 'https://vault.example', username: 'ada', password: FAKE })
    const id = provider.secretId as string
    const stored = await secretRow(id)

    expect(stored).toMatchObject({ purpose: 'datacenter_provider.password' })
    expect(stored?.ciphertext.includes(Buffer.from(FAKE))).toBe(false)
    expect((await gql(service, authorization, REVEAL, { id })).data).toEqual({ revealSecret: FAKE })

    await gql(service, authorization, UPDATE, { id: provider.id, input: { password: OTHER_FAKE } })

    expect((await gql(service, authorization, REVEAL, { id })).data).toEqual({ revealSecret: OTHER_FAKE })

    const removed = await gql(service, authorization, UPDATE, { id: provider.id, input: { password: null } })

    expect(removed.data?.['updateDatacenterProvider']).toMatchObject({ hasPassword: false, secretId: null })
    expect(await secretRow(id)).toBeUndefined()

    const again = await gql(service, authorization, UPDATE, { id: provider.id, input: { password: FAKE } })
    const next = (again.data?.['updateDatacenterProvider'] as Provider).secretId as string

    expect(await gql(service, authorization, DELETE, { id: provider.id })).toEqual({ data: { deleteDatacenterProvider: true } })
    expect(await secretRow(next)).toBeUndefined()
  })

  it('refuses a name that is taken in any case with CONFLICT, and a field that is not valid with BAD_USER_INPUT', async () => {
    await create('Taken')

    expect(codesOf(await gql(service, authorization, CREATE, { input: { name: `${PREFIX}TAKEN` } }))).toEqual(['CONFLICT'])
    expect(
      codesOf(await gql(service, authorization, CREATE, { input: { name: `${PREFIX}Site`, websiteUrl: 'ftp://x.example' } }))
    ).toEqual(['BAD_USER_INPUT'])
    expect(service.reported).toEqual([])
  })

  it('keeps a logo and a colour, and removes each with null', async () => {
    const base64 = pngBytes().toString('base64')
    const provider = await create('Painted', { logo: { mime: 'image/png', base64 }, color: '#00FF00' })

    expect(provider).toMatchObject({ logoDataUrl: `data:image/png;base64,${base64}`, color: '#00ff00' })

    const kept = await gql(service, authorization, UPDATE, { id: provider.id, input: {} })

    expect(kept.data?.['updateDatacenterProvider']).toMatchObject({ logoDataUrl: `data:image/png;base64,${base64}` })

    const cleared = await gql(service, authorization, UPDATE, { id: provider.id, input: { logo: null, color: null } })

    expect(cleared.data?.['updateDatacenterProvider']).toMatchObject({ logoDataUrl: null, color: null })
    expect(codesOf(await gql(service, authorization, UPDATE, { id: provider.id, input: { color: 'red' } }))).toEqual([
      'BAD_USER_INPUT'
    ])
  })

  it('searches and sorts by the name, the website and the user name', async () => {
    await create('beta', { websiteUrl: 'https://a.example', username: `${PREFIX}zoe` })
    await create('Alpha', { websiteUrl: 'https://b.example', username: `${PREFIX}ada` })

    const names = async (variables: Record<string, unknown>) =>
      (
        (await gql(service, authorization, LIST, { search: PREFIX, ...variables })).data?.['datacenterProviders'] as {
          items: { name: string }[]
        }
      ).items.map((item) => item.name.slice(PREFIX.length))

    expect(await names({})).toEqual(['Alpha', 'beta'])
    expect(await names({ sort: { field: 'WEBSITE_URL', direction: 'ASC' } })).toEqual(['beta', 'Alpha'])
    expect(await names({ sort: { field: 'USERNAME', direction: 'DESC' } })).toEqual(['beta', 'Alpha'])
    expect(await names({ search: `${PREFIX}ADA` })).toEqual(['Alpha'])
  })
})
