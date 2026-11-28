import type { Database } from '@thedoctorweb_agency/qpanel-common/db/schema'
import type { Kysely } from 'kysely'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { openTestDatabase } from '../support/db.mts'
import { codesOf, gql, newRunPrefix } from '../support/gql.mts'
import { type LiveService, startLiveService } from '../support/service.mts'

/**
 * The subdomain, service and tree operations against the real thing: PostgreSQL as `qpanel_test_app` (the unique constraints, the
 * port range and the all-or-none billing checks, the enum, the cascades, the `IN` read of a tree) and the Redis cluster as
 * `qpanel_dev` (the session). Every domain, registrar and client carries this file's run prefix; the subdomains and services under
 * them go with their domain. A test deletes what it made. Never the `admin` row.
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

/** Deletes what this file made: its domains (their subdomains and services cascade), then the clients and registrars they restrict. */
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

const SUBDOMAIN_FIELDS = 'id idDomain label fqdn unicodeFqdn environment notes createdAt updatedAt'
const SERVICE_FIELDS = 'id idSubdomain name port priceCents invoiceFrequency paymentTermsDays notes createdAt updatedAt'
const CREATE_SUBDOMAIN = `mutation ($input: SubdomainInput!) { createSubdomain(input: $input) { ${SUBDOMAIN_FIELDS} } }`
const UPDATE_SUBDOMAIN = `mutation ($id: ID!, $input: SubdomainUpdateInput!) { updateSubdomain(id: $id, input: $input) { ${SUBDOMAIN_FIELDS} } }`
const DELETE_SUBDOMAIN = 'mutation ($id: ID!) { deleteSubdomain(id: $id) }'
const CREATE_SERVICE = `mutation ($input: ServiceInput!) { createService(input: $input) { ${SERVICE_FIELDS} } }`
const UPDATE_SERVICE = `mutation ($id: ID!, $input: ServiceUpdateInput!) { updateService(id: $id, input: $input) { ${SERVICE_FIELDS} } }`
const DELETE_SERVICE = 'mutation ($id: ID!) { deleteService(id: $id) }'
const DELETE_DOMAIN = 'mutation ($id: ID!) { deleteDomain(id: $id) }'
const TREE = `query ($id: ID!) { domain(id: $id) { id name subdomains { ${SUBDOMAIN_FIELDS} services { ${SERVICE_FIELDS} } } } }`

const MISSING = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000'

let counter = 0

/** A domain with its registrar and client, inserted straight into the tables. Answers its id and its A-label name. */
async function newDomain(label = 'site'): Promise<{ id: string; name: string }> {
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
      name: `${PREFIX}${label}.example`,
      idRegistrar: registrar.id,
      idClient: client.id,
      expiresOn: '2031-06-30',
      priceCents: 1500
    })
    .returning(['id', 'name'])
    .executeTakeFirstOrThrow()
}

async function newSubdomain(idDomain: string, label: string, input: Record<string, unknown> = {}): Promise<string> {
  const answer = await gql(service, authorization, CREATE_SUBDOMAIN, { input: { idDomain, label, ...input } })

  expect(answer.errors).toBeUndefined()

  return (answer.data?.['createSubdomain'] as { id: string }).id
}

async function newService(idSubdomain: string, name: string, input: Record<string, unknown> = {}): Promise<string> {
  const answer = await gql(service, authorization, CREATE_SERVICE, { input: { idSubdomain, name, ...input } })

  expect(answer.errors).toBeUndefined()

  return (answer.data?.['createService'] as { id: string }).id
}

describe('createSubdomain', () => {
  it('stores the A-label, answers both forms of the FQDN, and stores the environment as the database spells it', async () => {
    const domain = await newDomain()
    const answer = await gql(service, authorization, CREATE_SUBDOMAIN, {
      input: { idDomain: domain.id, label: '  API.Staging ', environment: 'STAGING', notes: ' behind nginx ' }
    })
    const subdomain = answer.data?.['createSubdomain'] as Record<string, unknown>

    expect(answer.errors).toBeUndefined()
    expect(subdomain).toMatchObject({
      idDomain: domain.id,
      label: 'api.staging',
      fqdn: `api.staging.${domain.name}`,
      unicodeFqdn: `api.staging.${domain.name}`,
      environment: 'STAGING',
      notes: 'behind nginx'
    })

    const row = await db
      .selectFrom('subdomain')
      .selectAll()
      .where('id', '=', subdomain['id'] as string)
      .executeTakeFirstOrThrow()

    expect(row).toMatchObject({ label: 'api.staging', environment: 'staging', notes: 'behind nginx' })
  })

  it('creates a subdomain with no environment and no notes', async () => {
    const domain = await newDomain()
    const answer = await gql(service, authorization, CREATE_SUBDOMAIN, { input: { idDomain: domain.id, label: 'www' } })

    expect(answer.data?.['createSubdomain']).toMatchObject({ label: 'www', environment: null, notes: null })
  })

  it('stores an IDN label as its A-label under an IDN domain', async () => {
    const domain = await newDomain()
    const answer = await gql(service, authorization, CREATE_SUBDOMAIN, { input: { idDomain: domain.id, label: 'Müller' } })
    const subdomain = answer.data?.['createSubdomain'] as { label: string; fqdn: string; unicodeFqdn: string }

    expect(answer.errors).toBeUndefined()
    expect(subdomain.label).toBe('xn--mller-kva')
    expect(subdomain.fqdn).toBe(`xn--mller-kva.${domain.name}`)
    expect(subdomain.unicodeFqdn).toBe(`müller.${domain.name}`)
  })

  it('stores every environment', async () => {
    const domain = await newDomain()

    for (const environment of ['DEVELOPMENT', 'TESTING', 'STAGING', 'PRODUCTION']) {
      const answer = await gql(service, authorization, CREATE_SUBDOMAIN, {
        input: { idDomain: domain.id, label: environment.toLowerCase(), environment }
      })

      expect(answer.data?.['createSubdomain'], environment).toMatchObject({ environment })
    }
  })

  it('answers CONFLICT for a label used under the domain, in any case, and accepts it under another domain', async () => {
    const domain = await newDomain('one')
    const other = await newDomain('two')

    await newSubdomain(domain.id, 'api')

    expect(
      codesOf(await gql(service, authorization, CREATE_SUBDOMAIN, { input: { idDomain: domain.id, label: 'API' } }))
    ).toEqual(['CONFLICT'])
    expect(
      (await gql(service, authorization, CREATE_SUBDOMAIN, { input: { idDomain: other.id, label: 'api' } })).errors
    ).toBeUndefined()
    expect(service.reported).toEqual([])
  })

  it('answers NOT_FOUND for a domain that is not there, and BAD_USER_INPUT for a label that is not one', async () => {
    const domain = await newDomain()

    expect(codesOf(await gql(service, authorization, CREATE_SUBDOMAIN, { input: { idDomain: MISSING, label: 'api' } }))).toEqual(
      ['NOT_FOUND']
    )
    expect(codesOf(await gql(service, authorization, CREATE_SUBDOMAIN, { input: { idDomain: 'nope', label: 'api' } }))).toEqual([
      'NOT_FOUND'
    ])

    for (const label of ['', ' ', '_dmarc', 'a..b', '-a', 'a b', '*', 'a'.repeat(64), 'a/b']) {
      expect(
        codesOf(await gql(service, authorization, CREATE_SUBDOMAIN, { input: { idDomain: domain.id, label } })),
        label
      ).toEqual(['BAD_USER_INPUT'])
    }

    expect(await db.selectFrom('subdomain').select('id').where('idDomain', '=', domain.id).execute()).toEqual([])
    expect(service.reported).toEqual([])
  })
})

describe('updateSubdomain and deleteSubdomain', () => {
  it('patches what the input names, clears the environment and the notes with null, and moves updated_at', async () => {
    const domain = await newDomain()
    const id = await newSubdomain(domain.id, 'api', { environment: 'STAGING', notes: 'n' })
    const before = (await gql(service, authorization, TREE, { id: domain.id })).data?.['domain'] as {
      subdomains: { createdAt: string; updatedAt: string }[]
    }
    const answer = await gql(service, authorization, UPDATE_SUBDOMAIN, {
      id,
      input: { label: 'Web.Prod', environment: 'PRODUCTION' }
    })
    const after = answer.data?.['updateSubdomain'] as Record<string, unknown>

    expect(answer.errors).toBeUndefined()
    expect(after).toMatchObject({
      id,
      label: 'web.prod',
      fqdn: `web.prod.${domain.name}`,
      environment: 'PRODUCTION',
      notes: 'n',
      createdAt: before.subdomains[0]?.createdAt
    })
    expect(new Date(after['updatedAt'] as string).getTime()).toBeGreaterThan(
      new Date(before.subdomains[0]?.updatedAt ?? 0).getTime()
    )

    const cleared = await gql(service, authorization, UPDATE_SUBDOMAIN, { id, input: { environment: null, notes: null } })

    expect(cleared.data?.['updateSubdomain']).toMatchObject({ label: 'web.prod', environment: null, notes: null })

    const untouched = await gql(service, authorization, UPDATE_SUBDOMAIN, { id, input: {} })

    expect(untouched.data?.['updateSubdomain']).toMatchObject({ label: 'web.prod', environment: null })
  })

  it('answers CONFLICT for a label taken under the domain, NOT_FOUND for a subdomain that is not there, BAD_USER_INPUT for a bad label', async () => {
    const domain = await newDomain()

    await newSubdomain(domain.id, 'one')

    const two = await newSubdomain(domain.id, 'two')

    expect(codesOf(await gql(service, authorization, UPDATE_SUBDOMAIN, { id: two, input: { label: 'ONE' } }))).toEqual([
      'CONFLICT'
    ])
    expect(codesOf(await gql(service, authorization, UPDATE_SUBDOMAIN, { id: MISSING, input: {} }))).toEqual(['NOT_FOUND'])
    expect(codesOf(await gql(service, authorization, UPDATE_SUBDOMAIN, { id: 'nope', input: {} }))).toEqual(['NOT_FOUND'])
    expect(codesOf(await gql(service, authorization, UPDATE_SUBDOMAIN, { id: two, input: { label: '_x' } }))).toEqual([
      'BAD_USER_INPUT'
    ])
    expect(codesOf(await gql(service, authorization, UPDATE_SUBDOMAIN, { id: two, input: { label: null } }))).toEqual([
      'BAD_USER_INPUT'
    ])
  })

  it('deletes a subdomain with its services, once, and then answers NOT_FOUND', async () => {
    const domain = await newDomain()
    const id = await newSubdomain(domain.id, 'gone')

    await newService(id, 'nginx')

    expect((await gql(service, authorization, DELETE_SUBDOMAIN, { id })).data).toEqual({ deleteSubdomain: true })
    expect(await db.selectFrom('service').select('id').where('idSubdomain', '=', id).execute()).toEqual([])
    expect(codesOf(await gql(service, authorization, DELETE_SUBDOMAIN, { id }))).toEqual(['NOT_FOUND'])
    expect(codesOf(await gql(service, authorization, DELETE_SUBDOMAIN, { id: 'nope' }))).toEqual(['NOT_FOUND'])
  })
})

describe('createService and updateService', () => {
  it('creates a service with a name alone, with no port, no price and no notes', async () => {
    const domain = await newDomain()
    const id = await newSubdomain(domain.id, 'api')
    const answer = await gql(service, authorization, CREATE_SERVICE, { input: { idSubdomain: id, name: '  nginx ' } })

    expect(answer.data?.['createService']).toMatchObject({
      idSubdomain: id,
      name: 'nginx',
      port: null,
      priceCents: null,
      invoiceFrequency: null,
      paymentTermsDays: null,
      notes: null
    })
  })

  it('creates a service with a port, a price, a frequency, terms and notes, and stores the frequency as the database spells it', async () => {
    const domain = await newDomain()
    const parent = await newSubdomain(domain.id, 'api')
    const answer = await gql(service, authorization, CREATE_SERVICE, {
      input: {
        idSubdomain: parent,
        name: 'monitoring',
        port: 9100,
        priceCents: 1000,
        invoiceFrequency: 'ONE_OFF',
        paymentTermsDays: 0,
        notes: ' prometheus '
      }
    })
    const created = answer.data?.['createService'] as { id: string }

    expect(answer.errors).toBeUndefined()
    expect(created).toMatchObject({
      name: 'monitoring',
      port: 9100,
      priceCents: 1000,
      invoiceFrequency: 'ONE_OFF',
      paymentTermsDays: 0,
      notes: 'prometheus'
    })

    const row = await db.selectFrom('service').selectAll().where('id', '=', created.id).executeTakeFirstOrThrow()

    expect(row).toMatchObject({ port: 9100, priceCents: 1000, invoiceFrequency: 'one_off', paymentTermsDays: 0 })
  })

  it('accepts the bounds of the port and refuses what is outside them', async () => {
    const domain = await newDomain()
    const parent = await newSubdomain(domain.id, 'api')

    for (const port of [1, 65_535]) {
      expect(
        (await gql(service, authorization, CREATE_SERVICE, { input: { idSubdomain: parent, name: `p${port}`, port } })).errors
      ).toBeUndefined()
    }

    for (const port of [0, -1, 65_536]) {
      expect(
        codesOf(await gql(service, authorization, CREATE_SERVICE, { input: { idSubdomain: parent, name: `bad${port}`, port } })),
        String(port)
      ).toEqual(['BAD_USER_INPUT'])
    }
  })

  it('keeps the billing columns all null or all set, and says BAD_USER_INPUT, never a masked failure, for a partial group', async () => {
    const domain = await newDomain()
    const parent = await newSubdomain(domain.id, 'api')

    for (const [label, billing] of [
      ['a price alone', { priceCents: 1 }],
      ['a frequency alone', { invoiceFrequency: 'MONTHLY' }],
      ['terms alone', { paymentTermsDays: 30 }],
      ['a price and terms', { priceCents: 1, paymentTermsDays: 30 }],
      ['a negative price', { priceCents: -1, invoiceFrequency: 'MONTHLY', paymentTermsDays: 30 }],
      ['terms of 366 days', { priceCents: 1, invoiceFrequency: 'MONTHLY', paymentTermsDays: 366 }]
    ] as const) {
      expect(
        codesOf(await gql(service, authorization, CREATE_SERVICE, { input: { idSubdomain: parent, name: label, ...billing } })),
        label
      ).toEqual(['BAD_USER_INPUT'])
    }

    expect(service.reported).toEqual([])
    expect(await db.selectFrom('service').select('id').where('idSubdomain', '=', parent).execute()).toEqual([])
  })

  it('answers CONFLICT for a name used in the subdomain and accepts it in another subdomain', async () => {
    const domain = await newDomain()
    const parent = await newSubdomain(domain.id, 'api')
    const other = await newSubdomain(domain.id, 'web')

    await newService(parent, 'nginx')

    expect(
      codesOf(await gql(service, authorization, CREATE_SERVICE, { input: { idSubdomain: parent, name: 'nginx' } }))
    ).toEqual(['CONFLICT'])
    expect(
      (await gql(service, authorization, CREATE_SERVICE, { input: { idSubdomain: other, name: 'nginx' } })).errors
    ).toBeUndefined()
    expect(service.reported).toEqual([])
  })

  it('answers NOT_FOUND for a subdomain that is not there, and BAD_USER_INPUT for a bad name', async () => {
    const domain = await newDomain()
    const parent = await newSubdomain(domain.id, 'api')

    expect(codesOf(await gql(service, authorization, CREATE_SERVICE, { input: { idSubdomain: MISSING, name: 'x' } }))).toEqual([
      'NOT_FOUND'
    ])
    expect(codesOf(await gql(service, authorization, CREATE_SERVICE, { input: { idSubdomain: 'nope', name: 'x' } }))).toEqual([
      'NOT_FOUND'
    ])
    expect(codesOf(await gql(service, authorization, CREATE_SERVICE, { input: { idSubdomain: parent, name: '  ' } }))).toEqual([
      'BAD_USER_INPUT'
    ])
    expect(
      codesOf(await gql(service, authorization, CREATE_SERVICE, { input: { idSubdomain: parent, name: 'x'.repeat(101) } }))
    ).toEqual(['BAD_USER_INPUT'])
  })

  it('patches a service: the name, the port, the notes, and the billing group as one', async () => {
    const domain = await newDomain()
    const parent = await newSubdomain(domain.id, 'api')
    const id = await newService(parent, 'nginx', { port: 80, notes: 'n' })
    const before = (await gql(service, authorization, UPDATE_SERVICE, { id, input: {} })).data?.['updateService'] as Record<
      string,
      unknown
    >
    const priced = await gql(service, authorization, UPDATE_SERVICE, {
      id,
      input: {
        name: 'nginx-edge',
        port: null,
        priceCents: 500,
        invoiceFrequency: 'QUARTERLY',
        paymentTermsDays: 60,
        notes: null
      }
    })

    expect(priced.errors).toBeUndefined()
    expect(priced.data?.['updateService']).toMatchObject({
      id,
      name: 'nginx-edge',
      port: null,
      priceCents: 500,
      invoiceFrequency: 'QUARTERLY',
      paymentTermsDays: 60,
      notes: null,
      createdAt: before['createdAt']
    })
    expect(new Date((priced.data?.['updateService'] as { updatedAt: string }).updatedAt).getTime()).toBeGreaterThan(
      new Date(before['updatedAt'] as string).getTime()
    )

    const kept = await gql(service, authorization, UPDATE_SERVICE, { id, input: { port: 443 } })

    expect(kept.data?.['updateService']).toMatchObject({
      port: 443,
      priceCents: 500,
      invoiceFrequency: 'QUARTERLY',
      paymentTermsDays: 60
    })

    const cleared = await gql(service, authorization, UPDATE_SERVICE, { id, input: { priceCents: null } })

    expect(cleared.data?.['updateService']).toMatchObject({
      priceCents: null,
      invoiceFrequency: null,
      paymentTermsDays: null,
      port: 443
    })
  })

  it('refuses a partial billing group on an update, and leaves the service as it was', async () => {
    const domain = await newDomain()
    const parent = await newSubdomain(domain.id, 'api')
    const id = await newService(parent, 'nginx')

    for (const input of [
      { priceCents: 5 },
      { invoiceFrequency: 'ANNUAL' },
      { paymentTermsDays: 30 },
      { priceCents: 5, invoiceFrequency: null, paymentTermsDays: 30 },
      { port: 0 },
      { name: null }
    ]) {
      expect(codesOf(await gql(service, authorization, UPDATE_SERVICE, { id, input })), JSON.stringify(input)).toEqual([
        'BAD_USER_INPUT'
      ])
    }

    expect(await db.selectFrom('service').select(['priceCents', 'port']).where('id', '=', id).executeTakeFirstOrThrow()).toEqual(
      {
        priceCents: null,
        port: null
      }
    )
    expect(service.reported).toEqual([])
  })

  it('answers CONFLICT for a name taken in the subdomain, and NOT_FOUND for a service that is not there', async () => {
    const domain = await newDomain()
    const parent = await newSubdomain(domain.id, 'api')

    await newService(parent, 'one')

    const two = await newService(parent, 'two')

    expect(codesOf(await gql(service, authorization, UPDATE_SERVICE, { id: two, input: { name: 'one' } }))).toEqual(['CONFLICT'])
    expect(codesOf(await gql(service, authorization, UPDATE_SERVICE, { id: MISSING, input: {} }))).toEqual(['NOT_FOUND'])
    expect(codesOf(await gql(service, authorization, UPDATE_SERVICE, { id: 'nope', input: {} }))).toEqual(['NOT_FOUND'])
  })

  it('deletes a service once, and then answers NOT_FOUND', async () => {
    const domain = await newDomain()
    const parent = await newSubdomain(domain.id, 'api')
    const id = await newService(parent, 'gone')

    expect((await gql(service, authorization, DELETE_SERVICE, { id })).data).toEqual({ deleteService: true })
    expect(codesOf(await gql(service, authorization, DELETE_SERVICE, { id }))).toEqual(['NOT_FOUND'])
    expect(codesOf(await gql(service, authorization, DELETE_SERVICE, { id: 'nope' }))).toEqual(['NOT_FOUND'])
  })
})

describe('the tree of a domain', () => {
  it('reads every subdomain by label and every service by name, each under its own parent', async () => {
    const domain = await newDomain()
    const other = await newDomain('other')
    const web = await newSubdomain(domain.id, 'web', { environment: 'PRODUCTION' })
    const api = await newSubdomain(domain.id, 'api.staging', { environment: 'STAGING' })
    const bare = await newSubdomain(domain.id, 'bare')
    const foreign = await newSubdomain(other.id, 'aaa')

    await newService(web, 'redis', { port: 6379 })
    await newService(web, 'Nginx', { port: 443, priceCents: 900, invoiceFrequency: 'MONTHLY', paymentTermsDays: 30 })
    await newService(web, 'app')
    await newService(api, 'api', { port: 8080 })
    await newService(foreign, 'foreign')

    const answer = await gql(service, authorization, TREE, { id: domain.id })
    const tree = (
      answer.data?.['domain'] as {
        subdomains: {
          id: string
          label: string
          environment: string | null
          services: { name: string; port: number | null }[]
        }[]
      }
    ).subdomains

    expect(answer.errors).toBeUndefined()
    expect(tree.map((subdomain) => [subdomain.id, subdomain.label, subdomain.environment])).toEqual([
      [api, 'api.staging', 'STAGING'],
      [bare, 'bare', null],
      [web, 'web', 'PRODUCTION']
    ])
    expect(tree.map((subdomain) => subdomain.services.map((svc) => svc.name))).toEqual([['api'], [], ['app', 'Nginx', 'redis']])
    expect(tree[2]?.services.map((svc) => svc.port)).toEqual([null, 443, 6379])
    expect(tree[2]?.services[1]).toMatchObject({ priceCents: 900, invoiceFrequency: 'MONTHLY', paymentTermsDays: 30 })
  })

  it('answers an empty tree for a domain with no subdomain', async () => {
    const domain = await newDomain()

    expect((await gql(service, authorization, TREE, { id: domain.id })).data?.['domain']).toEqual({
      id: domain.id,
      name: domain.name,
      subdomains: []
    })
  })

  it('answers the services of a subdomain that comes out of a mutation, from a query of their own', async () => {
    const domain = await newDomain()
    const id = await newSubdomain(domain.id, 'api')

    await newService(id, 'nginx')

    const answer = await gql(
      service,
      authorization,
      `mutation ($id: ID!) { updateSubdomain(id: $id, input: { notes: "x" }) { id services { name } } }`,
      { id }
    )

    expect(answer.data?.['updateSubdomain']).toEqual({ id, services: [{ name: 'nginx' }] })
  })

  it('goes with its domain: deleting the domain deletes its subdomains and their services', async () => {
    const domain = await newDomain()
    const parent = await newSubdomain(domain.id, 'api')
    const child = await newService(parent, 'nginx')

    expect((await gql(service, authorization, DELETE_DOMAIN, { id: domain.id })).data).toEqual({ deleteDomain: true })
    expect(await db.selectFrom('subdomain').select('id').where('id', '=', parent).execute()).toEqual([])
    expect(await db.selectFrom('service').select('id').where('id', '=', child).execute()).toEqual([])
  })
})
