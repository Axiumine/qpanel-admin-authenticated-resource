import { afterEach, describe, expect, it } from 'vitest'

import { startTestApp, type TestApp } from '../support/app.mts'

/**
 * The `sort` argument of every list, over the real Koa and Apollo stack and a fake PostgreSQL: what each field puts in the
 * `ORDER BY`, in both directions, how several keys combine, what no key means and what is refused before a statement is sent.
 * That PostgreSQL then answers the rows in that order is proved by the integration tests.
 */
let running: TestApp | undefined

afterEach(async () => {
  await running?.stop()
  running = undefined
})

async function start(): Promise<TestApp> {
  running = await startTestApp({ db: { rows: (sql) => (sql.includes('as "total"') ? [{ total: '0' }] : []) } })

  return running
}

/** The `ORDER BY` of the page's statement, up to its `LIMIT`. */
async function orderOf(app: TestApp, query: string): Promise<string | undefined> {
  const before = app.fakeDb.statements.length

  expect((await app.post({ query })).json()).not.toHaveProperty('errors')

  const page = app.fakeDb.statements.slice(before).find((sql) => sql.includes(' limit '))

  return page === undefined ? undefined : / order by (.*) limit /u.exec(page)?.[1]
}

const DOMAIN = '"qpanel"."domain"'
const NODE = '"qpanel"."db_instance_node"'

const DATACENTER_NAMES = `(select string_agg(lower("hosted"."name"), ', ' order by "hosted"."position", "hosted"."id") as "names" from (select distinct on (${NODE}."id_datacenter") "qpanel"."datacenter"."name", ${NODE}."position", ${NODE}."id" from ${NODE} inner join "qpanel"."datacenter" on "qpanel"."datacenter"."id" = ${NODE}."id_datacenter" where ${NODE}."id_db_instance" = "qpanel"."db_instance"."id" order by ${NODE}."id_datacenter", ${NODE}."position", ${NODE}."id") as "hosted")`
const PROVIDERS = '"qpanel"."datacenter_provider"'
const PROVIDER_NAME = `lower((select ${PROVIDERS}."name" from ${PROVIDERS} where ${PROVIDERS}."id" = "qpanel"."datacenter"."id_datacenter_provider"))`
const SERVER = '"qpanel"."server"'
const ISO = '"qpanel"."iso_image"'
const ISO_NAME = `lower((select ${ISO}."name" from ${ISO} where ${ISO}."id" = ${SERVER}."id_iso_image"))`
const DISKS = `(select sum("qpanel"."server_disk"."size_gb") as "total_gb" from "qpanel"."server_disk" where "qpanel"."server_disk"."id_server" = ${SERVER}."id")`
const NODE_COUNT = `(select count(*) as "nodes" from ${NODE} where ${NODE}."id_db_instance" = "qpanel"."db_instance"."id")`

interface List {
  readonly name: string
  /** The id that breaks ties, as the statement names it. */
  readonly id: string
  /** The order with no sort. */
  readonly unsorted: string
  /** What each field orders by: one expression, or several. */
  readonly fields: Readonly<Record<string, readonly string[]>>
}

const dates = { CREATED_AT: ['"created_at"'], UPDATED_AT: ['"updated_at"'] }

const LISTS: readonly List[] = [
  {
    name: 'domains',
    id: `${DOMAIN}."id"`,
    unsorted: `lower(${DOMAIN}."name") asc nulls last, ${DOMAIN}."id" asc`,
    fields: {
      NAME: [`lower(${DOMAIN}."name")`],
      REGISTRAR_NAME: ['lower("qpanel"."registrar"."name")'],
      CLIENT_NAME: ['lower("qpanel"."client"."legal_name")'],
      EXPIRES_ON: [`${DOMAIN}."expires_on"`],
      PRICE_CENTS: [`${DOMAIN}."price_cents"`],
      CREATED_AT: [`${DOMAIN}."created_at"`],
      UPDATED_AT: [`${DOMAIN}."updated_at"`]
    }
  },
  {
    name: 'dbInstances',
    id: '"id"',
    unsorted: 'lower("name") asc nulls last, "id" asc',
    fields: {
      NAME: ['lower("name")'],
      ENGINE: ['cast("engine" as text)'],
      TOPOLOGY: ['"topology"'],
      DATACENTERS: [DATACENTER_NAMES],
      ENVIRONMENTS: ['cast("environments" as qpanel.environment[])'],
      NODE_COUNT: [NODE_COUNT],
      ...dates
    }
  },
  {
    name: 'clients',
    id: '"id"',
    unsorted: 'lower("legal_name") asc nulls last, "id" asc',
    fields: {
      LEGAL_NAME: ['lower("legal_name")'],
      TRADING_NAME: ['lower("trading_name")'],
      CITY: ['lower("city")'],
      EMAIL: ['lower("email")'],
      STATUS: ['"archived_at" is not null'],
      ...dates
    }
  },
  {
    name: 'registrars',
    id: '"id"',
    unsorted: 'lower("name") asc nulls last, "id" asc',
    fields: { NAME: ['lower("name")'], WEBSITE_URL: ['lower("website_url")'], ...dates }
  },
  {
    name: 'datacenterProviders',
    id: '"id"',
    unsorted: 'lower("name") asc nulls last, "id" asc',
    fields: {
      NAME: ['lower("name")'],
      WEBSITE_URL: ['lower("website_url")'],
      USERNAME: ['lower("username")'],
      HAS_PASSWORD: ['"id_secret" is not null'],
      ...dates
    }
  },
  {
    name: 'gpus',
    id: '"id"',
    unsorted: 'lower("name") asc nulls last, "id" asc',
    fields: { NAME: ['lower("name")'], ...dates }
  },
  {
    name: 'datacenters',
    id: '"id"',
    unsorted: 'lower("name") asc nulls last, "id" asc',
    fields: { NAME: ['lower("name")'], PROVIDER: [PROVIDER_NAME], REGION: ['lower("region")'], ...dates }
  },
  {
    name: 'servers',
    id: `${SERVER}."id"`,
    unsorted: `lower("qpanel"."datacenter"."name") asc nulls last, lower(${SERVER}."name") asc nulls last, ${SERVER}."id" asc`,
    fields: {
      NAME: [`lower(${SERVER}."name")`],
      DATACENTER_NAME: ['lower("qpanel"."datacenter"."name")'],
      ISO_IMAGE: [ISO_NAME],
      CPU_COUNT: [`${SERVER}."cpu_count"`],
      RAM_GB: [`${SERVER}."ram_gb"`],
      DISK_GB: [DISKS],
      CREATED_AT: [`${SERVER}."created_at"`],
      UPDATED_AT: [`${SERVER}."updated_at"`]
    }
  },
  {
    name: 'auditEvents',
    id: '"id"',
    unsorted: '"id" desc',
    fields: {
      OCCURRED_AT: ['"occurred_at"'],
      ACTION: ['lower("action")'],
      ENTITY: ['lower("entity_type")', 'lower("entity_id")'],
      IP: ['"ip"']
    }
  }
]

/** One key's part of the clause: each of its expressions in the key's direction, a row with no value last. */
const part = (list: List, field: string, direction: 'asc' | 'desc'): string =>
  (list.fields[field] ?? []).map((expression) => `${expression} ${direction} nulls last`).join(', ')

describe.each(LISTS)('the sort of $name', (list) => {
  const fields = Object.keys(list.fields)

  it('orders by each field it names, in either direction, ascending when none is named, ties broken by id that way', async () => {
    const app = await start()

    for (const field of fields) {
      const query = (key: string) => `{ ${list.name}(sort: [{ field: ${field}${key} }]) { total } }`
      const ascending = `${part(list, field, 'asc')}, ${list.id} asc`

      expect(await orderOf(app, query('')), field).toBe(ascending)
      expect(await orderOf(app, query(', direction: ASC')), field).toBe(ascending)
      expect(await orderOf(app, query(', direction: DESC')), field).toBe(`${part(list, field, 'desc')}, ${list.id} desc`)
    }
  })

  it('applies several keys in the order they are named, the id in the direction of the last one', async () => {
    const app = await start()
    const [first = '', second = '', third = ''] = fields
    const sort = (directions: readonly string[]) =>
      [first, second, third].map((field, index) => `{ field: ${field}, direction: ${directions[index]} }`).join(', ')

    expect(await orderOf(app, `{ ${list.name}(sort: [${sort(['ASC', 'ASC', 'DESC'])}]) { total } }`)).toBe(
      `${part(list, first, 'asc')}, ${part(list, second, 'asc')}, ${part(list, third, 'desc')}, ${list.id} desc`
    )
    expect(await orderOf(app, `{ ${list.name}(sort: [${sort(['DESC', 'DESC', 'ASC'])}]) { total } }`)).toBe(
      `${part(list, first, 'desc')}, ${part(list, second, 'desc')}, ${part(list, third, 'asc')}, ${list.id} asc`
    )
  })

  it('takes every field at once, last one first', async () => {
    const app = await start()
    const reversed = [...fields].reverse()
    const sort = reversed.map((field) => `{ field: ${field} }`).join(', ')

    expect(await orderOf(app, `{ ${list.name}(sort: [${sort}]) { total } }`)).toBe(
      `${reversed.map((field) => part(list, field, 'asc')).join(', ')}, ${list.id} asc`
    )
  })

  it.each([
    ['no sort', ''],
    ['a null sort', '(sort: null)'],
    ['an empty sort', '(sort: [])']
  ])('is its default order with %s', async (_label, args) => {
    const app = await start()

    expect(await orderOf(app, `{ ${list.name}${args} { total } }`)).toBe(list.unsorted)
  })

  it('takes one entry outside a list as a list of one', async () => {
    const app = await start()
    const [first = ''] = fields

    expect(await orderOf(app, `{ ${list.name}(sort: { field: ${first}, direction: DESC }) { total } }`)).toBe(
      `${part(list, first, 'desc')}, ${list.id} desc`
    )
  })

  it.each([
    ['the same direction', 'ASC', 'ASC'],
    ['the other direction', 'ASC', 'DESC']
  ])('refuses a field named twice with %s, before PostgreSQL is asked', async (_label, one, two) => {
    const app = await start()

    for (const field of fields) {
      const response = await app.post({
        query: `{ ${list.name}(sort: [{ field: ${field}, direction: ${one} }, { field: ${field}, direction: ${two} }]) { total } }`
      })

      expect(response.json(), field).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
    }

    const apart = await app.post({
      query: `{ ${list.name}(sort: [{ field: ${fields[0]} }, { field: ${fields[1]} }, { field: ${fields[0]} }]) { total } }`
    })

    expect(apart.json()).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
    expect(app.fakeDb.statements).toEqual([])
  })

  it.each([
    ['a column name as the field', '{ field: "name; drop table domain" }'],
    ['a field the list does not have', '{ field: PASSWORD }'],
    ['an entry with no field', '{ direction: ASC }'],
    ['a null entry', 'null'],
    ['a direction that is none', `{ field: __FIELD__, direction: SIDEWAYS }`],
    ['a null direction', `{ field: __FIELD__, direction: null }`]
  ])('refuses %s, before PostgreSQL is asked', async (_label, entry) => {
    const app = await start()
    const response = await app.post({
      query: `{ ${list.name}(sort: [${entry.replace('__FIELD__', fields[0] ?? '')}]) { total } }`
    })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'BAD_REQUEST' } }] })
    expect(app.fakeDb.statements).toEqual([])
  })
})

describe('the default sort of domains', () => {
  it.each([
    ['no sort', ''],
    ['a null sort', ', sort: null'],
    ['an empty sort', ', sort: []']
  ])('is the soonest expiry first under the expiry filter with %s', async (_label, sort) => {
    const app = await start()

    expect(await orderOf(app, `{ domains(expiringWithinDays: 0${sort}) { total } }`)).toBe(
      `${DOMAIN}."expires_on" asc nulls last, ${DOMAIN}."id" asc`
    )
  })

  it('gives way to the sort the caller names, under the expiry filter too', async () => {
    const app = await start()

    expect(
      await orderOf(app, '{ domains(expiringWithinDays: 30, sort: [{ field: PRICE_CENTS, direction: DESC }]) { total } }')
    ).toBe(`${DOMAIN}."price_cents" desc nulls last, ${DOMAIN}."id" desc`)
  })
})
