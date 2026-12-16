import { randomBytes } from 'node:crypto'

import type { Database } from '@axiumine/qpanel-common/db/schema'
import { type Kysely, sql } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { writeAuditEvent } from '../../src/audit/writeAuditEvent.mts'
import { AUDIT_ACTIONS } from '../../src/modules/audit/actions.mts'
import { auditEventsFor, uniqueUserAgent } from '../support/audit.mts'
import { openTestDatabase } from '../support/db.mts'
import { codesOf, gql } from '../support/gql.mts'
import { type LiveService, startLiveService } from '../support/service.mts'

/**
 * The audit log reads against the real thing: PostgreSQL as `qpanel_test_app` (the identity order, the `inet` and `jsonb` columns, the
 * `timestamptz` bounds of a day) and the Redis cluster as `qpanel_dev` (the session). `audit_event` is append-only for the app role, so
 * a test cannot clean it and the table is shared by every run: every row this file writes carries an `entity_type` of its own test's, and
 * a test reads through that filter, never a global count. Never the `admin` row.
 */
const RUN = randomBytes(4).toString('hex')

let service: LiveService
let db: Kysely<Database>
let authorization: string
/** The `entity_type` of the test that is running: no two tests, and no two runs, share one. */
let type = ''

beforeAll(async () => {
  db = openTestDatabase()
  service = await startLiveService()
  authorization = (await service.login()).authorization
})

beforeEach(() => {
  counter += 1
  type = `test-${RUN}-${counter}`
})

afterAll(async () => {
  await service.stop()
  await db.destroy()
})

const EVENT_FIELDS = 'id occurredAt action entityType entityId ip userAgent detail'
const EVENTS = `query ($filter: AuditEventFilter, $sort: [AuditEventSort!], $limit: Int, $offset: Int) {
  auditEvents(filter: $filter, sort: $sort, limit: $limit, offset: $offset) { total items { ${EVENT_FIELDS} } } }`

interface Event {
  id: string
  occurredAt: string
  action: string
  entityType: string | null
  entityId: string | null
  ip: string | null
  userAgent: string | null
  detail: Record<string, unknown>
}

interface Page {
  total: number
  items: Event[]
}

let counter = 0

/** A row of this test's own type, at `occurredAt`, straight into the table; answers its id. */
async function insert(
  row: {
    action?: string
    entityId?: string | null
    occurredAt?: Date | ReturnType<typeof sql<Date>>
    ip?: string | null
    detail?: object
  } = {}
): Promise<string> {
  counter += 1

  const inserted = await db
    .insertInto('auditEvent')
    .values({
      action: row.action ?? 'login_failed',
      entityType: type,
      entityId: row.entityId === undefined ? `e${counter}` : row.entityId,
      ip: row.ip === undefined ? null : row.ip,
      userAgent: `ua-${RUN}-${counter}`,
      detail: JSON.stringify(row.detail ?? {}),
      ...(row.occurredAt === undefined ? {} : { occurredAt: row.occurredAt })
    })
    .returning('id')
    .executeTakeFirstOrThrow()

  return inserted.id
}

/** This test's rows, through the filter. */
async function events(filter: Record<string, unknown> = {}, limit?: number, offset?: number): Promise<Page> {
  const answer = await gql(service, authorization, EVENTS, {
    filter: { entityType: type, ...filter },
    ...(limit === undefined ? {} : { limit }),
    ...(offset === undefined ? {} : { offset })
  })

  expect(answer.errors).toBeUndefined()

  return answer.data?.['auditEvents'] as Page
}

describe('auditEvents', () => {
  it("answers this run's rows newest first by id, whatever time they claim, with every field of the row", async () => {
    const older = await insert({
      action: 'login_succeeded',
      entityId: '1',
      occurredAt: new Date('2026-03-04T05:06:07.089Z'),
      ip: '203.0.113.7',
      detail: { rememberMe: true }
    })
    // inserted second, so it has the higher id, though it claims an earlier time
    const newer = await insert({
      action: 'login_failed',
      entityId: '2',
      occurredAt: new Date('2025-01-01T00:00:00.000Z'),
      ip: '2001:db8::1'
    })
    const page = await events()

    expect(page.total).toBe(2)
    expect(page.items.map((event) => event.id)).toStrictEqual([newer, older])
    expect(page.items[1]).toStrictEqual({
      id: older,
      occurredAt: '2026-03-04T05:06:07.089Z',
      action: 'login_succeeded',
      entityType: type,
      entityId: '1',
      ip: '203.0.113.7',
      userAgent: expect.stringMatching(/^ua-/u) as string,
      detail: { rememberMe: true }
    })
    expect(page.items[0]).toMatchObject({ action: 'login_failed', ip: '2001:db8::1', detail: {} })
  })

  it('answers null for a row with no entity, no address and no agent, and the detail as stored', async () => {
    const id = await insert({ entityId: null })

    await db
      .insertInto('auditEvent')
      .values({
        action: 'master_key_rewrapped',
        entityType: type,
        detail: JSON.stringify({ toKeyVersion: 2, rewrapped: 5, failed: 0 })
      })
      .execute()

    const page = await events({ actions: ['master_key_rewrapped'] })

    expect(page.items).toHaveLength(1)
    expect(page.items[0]).toMatchObject({
      entityId: null,
      ip: null,
      userAgent: null,
      detail: { toKeyVersion: 2, rewrapped: 5, failed: 0 }
    })
    expect((await events({ actions: ['login_failed'], entityId: undefined })).items.map((event) => event.id)).toContain(id)
  })

  it('reads a row the real writer wrote: the same action, entity, address and detail', async () => {
    const userAgent = uniqueUserAgent('writer')

    await writeAuditEvent(db, {
      action: 'secret_revealed',
      entityType: 'secret',
      entityId: `secret-${RUN}`,
      client: { ip: '198.51.100.23', userAgent },
      detail: {}
    })

    const answer = await gql(service, authorization, EVENTS, { filter: { entityType: 'secret', entityId: `secret-${RUN}` } })
    const page = answer.data?.['auditEvents'] as Page

    expect(page.total).toBe(1)
    expect(page.items[0]).toMatchObject({
      action: 'secret_revealed',
      entityType: 'secret',
      entityId: `secret-${RUN}`,
      ip: '198.51.100.23',
      userAgent,
      detail: {}
    })
  })

  it('filters by action: one, several, and none at all', async () => {
    await insert({ action: 'login_failed' })
    await insert({ action: 'login_succeeded' })
    await insert({ action: 'password_changed' })

    expect((await events()).total).toBe(3)
    expect((await events({ actions: ['login_failed'] })).items.map((event) => event.action)).toStrictEqual(['login_failed'])
    expect(
      (await events({ actions: ['password_changed', 'login_failed'] })).items.map((event) => event.action).sort()
    ).toStrictEqual(['login_failed', 'password_changed'])
    expect((await events({ actions: ['secret_revealed'] })).total).toBe(0)
    expect((await events({ actions: [] })).total).toBe(3)
  })

  it('filters by entity id, exactly', async () => {
    await insert({ entityId: 'abc' })
    await insert({ entityId: 'abcd' })
    await insert({ entityId: 'ABC' })

    expect((await events({ entityId: 'abc' })).items.map((event) => event.entityId)).toStrictEqual(['abc'])
    expect((await events({ entityId: 'ab' })).total).toBe(0)
  })

  it('takes a text with wildcards or quotes as that text, and finds nothing for it', async () => {
    await insert({ entityId: 'a%b' })
    await insert({ entityId: 'axb' })

    expect((await events({ entityId: 'a%b' })).items.map((event) => event.entityId)).toStrictEqual(['a%b'])
    expect((await events({ entityId: "x' or 1=1 --" })).total).toBe(0)
  })

  it('keeps whole days in UTC: the first instant of the first day, up to the last instant of the last one', async () => {
    const before = await insert({ occurredAt: new Date('2025-12-31T23:59:59.999Z') })
    const first = await insert({ occurredAt: new Date('2026-01-01T00:00:00.000Z') })
    const last = await insert({ occurredAt: new Date('2026-01-02T23:59:59.999Z') })
    const after = await insert({ occurredAt: new Date('2026-01-03T00:00:00.000Z') })
    const ids = async (filter: Record<string, unknown>) => (await events(filter)).items.map((event) => event.id).sort()

    expect(await ids({ from: '2026-01-01', to: '2026-01-02' })).toStrictEqual([first, last].sort())
    expect(await ids({ from: '2026-01-01', to: '2026-01-01' })).toStrictEqual([first])
    expect(await ids({ from: '2026-01-02', to: '2026-01-02' })).toStrictEqual([last])
    expect(await ids({ from: '2026-01-02' })).toStrictEqual([last, after].sort())
    expect(await ids({ to: '2025-12-31' })).toStrictEqual([before])
    expect(await ids({ to: '2026-01-01' })).toStrictEqual([before, first].sort())
  })

  it('keeps a row of the last microsecond of the last day: timestamptz has more digits than a Date', async () => {
    const late = await insert({ occurredAt: sql<Date>`'2026-01-02T23:59:59.999999Z'::timestamptz` })
    const midnight = await insert({ occurredAt: sql<Date>`'2026-01-03T00:00:00.000001Z'::timestamptz` })
    const ids = async (filter: Record<string, unknown>) => (await events(filter)).items.map((event) => event.id).sort()

    expect(await ids({ to: '2026-01-02' })).toStrictEqual([late])
    expect(await ids({ from: '2026-01-02', to: '2026-01-02' })).toStrictEqual([late])
    expect(await ids({ from: '2026-01-03' })).toStrictEqual([midnight])
  })

  it('pages: the offset skips, the limit cuts, the total stays', async () => {
    const ids: string[] = []

    for (let index = 0; index < 5; index += 1) ids.push(await insert())

    const newestFirst = [...ids].reverse()
    const first = await events({}, 2, 0)
    const second = await events({}, 2, 2)
    const third = await events({}, 2, 4)
    const beyond = await events({}, 2, 10)

    expect([first.total, second.total, third.total, beyond.total]).toStrictEqual([5, 5, 5, 5])
    expect(first.items.map((event) => event.id)).toStrictEqual(newestFirst.slice(0, 2))
    expect(second.items.map((event) => event.id)).toStrictEqual(newestFirst.slice(2, 4))
    expect(third.items.map((event) => event.id)).toStrictEqual(newestFirst.slice(4))
    expect(beyond.items).toStrictEqual([])
  })

  it('answers 50 rows by default and at most 100 on a page', async () => {
    for (let index = 0; index < 52; index += 1) await insert()

    const page = await events()
    const big = await events({}, 100)

    expect(page.total).toBeGreaterThanOrEqual(52)
    expect(page.items).toHaveLength(50)
    expect(big.items).toHaveLength(Math.min(100, big.total))
  })

  it.each([
    ['an unknown action', { actions: ['nope'] }],
    ['a date that does not exist', { from: '2026-02-30' }],
    ['a start after the end', { from: '2026-03-01', to: '2026-02-28' }],
    ['an entity type over 64 characters', { entityType: 't'.repeat(65) }]
  ])('answers BAD_USER_INPUT for %s', async (_label, filter) => {
    expect(codesOf(await gql(service, authorization, EVENTS, { filter }))).toStrictEqual(['BAD_USER_INPUT'])
  })

  it.each([
    ['a limit of 0', { limit: 0 }],
    ['a limit of 101', { limit: 101 }],
    ['a negative offset', { offset: -1 }]
  ])('answers BAD_USER_INPUT for %s', async (_label, variables) => {
    expect(codesOf(await gql(service, authorization, EVENTS, variables))).toStrictEqual(['BAD_USER_INPUT'])
  })

  it('writes no audit row when the log is read: a read with a User-Agent of its own leaves none under it', async () => {
    const userAgent = uniqueUserAgent('read-log')
    // An operation has one root field (`singleRootField`): the two reads of the log are two requests.
    const statuses: number[] = []

    for (const query of ['{ auditEvents(limit: 5) { total items { id } } }', '{ auditActions }']) {
      const response = await fetch(`${service.url}/admin-authenticated-resource`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization, 'user-agent': userAgent },
        body: JSON.stringify({ query })
      })

      statuses.push(response.status)
    }

    expect(statuses).toStrictEqual([200, 200])
    expect(await auditEventsFor(db, userAgent)).toStrictEqual([])
  })

  it('has no way to write: the app role cannot change a row, and the schema has no mutation for it', async () => {
    const id = await insert()

    await expect(db.updateTable('auditEvent').set({ action: 'x' }).where('id', '=', id).execute()).rejects.toMatchObject({
      code: '42501'
    })
    await expect(db.deleteFrom('auditEvent').where('id', '=', id).execute()).rejects.toMatchObject({ code: '42501' })
    expect(codesOf(await gql(service, authorization, 'mutation { deleteAuditEvent(id: "1") }'))).toStrictEqual(['BAD_REQUEST'])
  })

  it('answers 498 with no access token, and reads nothing', async () => {
    const response = await fetch(`${service.url}/admin-authenticated-resource`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '{ auditEvents { total } }' })
    })

    expect(response.status).toBe(498)
  })
})

describe('auditActions', () => {
  it('answers the actions the log can be filtered by', async () => {
    const answer = await gql(service, authorization, '{ auditActions }')

    expect(answer.data).toStrictEqual({ auditActions: [...AUDIT_ACTIONS] })
  })
})

describe('the sort of auditEvents', () => {
  const key = (field: string, direction = 'ASC') => ({ field, direction })

  /** This test's rows in the order `sort` gives, by their ids. */
  async function sorted(sort: unknown, limit?: number, offset?: number): Promise<string[]> {
    const answer = await gql(service, authorization, EVENTS, { filter: { entityType: type }, sort, limit, offset })

    expect(answer.errors).toBeUndefined()

    return (answer.data?.['auditEvents'] as Page).items.map((event) => event.id)
  }

  const at = (day: number) => new Date(Date.UTC(2026, 0, day))

  it('orders by the time the event happened, either direction, whatever the order of the ids', async () => {
    const second = await insert({ occurredAt: at(2) })
    const third = await insert({ occurredAt: at(3) })
    const first = await insert({ occurredAt: at(1) })

    expect(await sorted([key('OCCURRED_AT')])).toStrictEqual([first, second, third])
    expect(await sorted([key('OCCURRED_AT', 'DESC')])).toStrictEqual([third, second, first])
  })

  it('orders by the action, ties by id in the direction of the sort', async () => {
    const secretOne = await insert({ action: 'secret_revealed' })
    const admin = await insert({ action: 'admin_setup' })
    const login = await insert({ action: 'login_failed' })
    const secretTwo = await insert({ action: 'secret_revealed' })

    expect(await sorted([key('ACTION')])).toStrictEqual([admin, login, secretOne, secretTwo])
    expect(await sorted([key('ACTION', 'DESC')])).toStrictEqual([secretTwo, secretOne, login, admin])
  })

  it('orders by the address as an address, IPv4 before IPv6, none last in both directions', async () => {
    const none = await insert()
    const ten = await insert({ ip: '10.0.0.10' })
    const six = await insert({ ip: '2001:db8::1' })
    const nine = await insert({ ip: '10.0.0.9' })
    const high = await insert({ ip: '192.168.0.1' })

    expect(await sorted([key('IP')])).toStrictEqual([nine, ten, high, six, none])
    expect(await sorted([key('IP', 'DESC')])).toStrictEqual([six, high, ten, nine, none])
  })

  it('orders by the entity type and then the entity id, ignoring case, no value last in both directions', async () => {
    // rows of several types, so the test's own filter is a day nobody else writes in, and the page is cut to its own ids
    const day = new Date(Date.UTC(1100, 0, 1) + (randomBytes(4).readUInt32BE() % 290_000) * 86_400_000)
    const row = async (entityType: string | null, entityId: string | null) =>
      (
        await db
          .insertInto('auditEvent')
          .values({ action: 'login_failed', entityType, entityId, occurredAt: day, detail: '{}' })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id
    const bx = await row(`${type}-B`, 'x')
    const az = await row(`${type}-a`, 'z')
    const aB = await row(`${type}-a`, 'B')
    const nothing = await row(null, 'm')
    const aNone = await row(`${type}-a`, null)
    const aa = await row(`${type}-a`, 'a')
    const own = [bx, az, aB, nothing, aNone, aa]
    const date = day.toISOString().slice(0, 10)
    const order = async (direction: string) => {
      const answer = await gql(service, authorization, EVENTS, {
        filter: { from: date, to: date },
        sort: [key('ENTITY', direction)],
        limit: 100
      })

      return (answer.data?.['auditEvents'] as Page).items.map((event) => event.id).filter((id) => own.includes(id))
    }

    expect(await order('ASC')).toStrictEqual([aa, aB, az, aNone, bx, nothing])
    expect(await order('DESC')).toStrictEqual([bx, az, aB, aa, aNone, nothing])
  })

  it('applies several keys in order, each in its own direction, and pages through them', async () => {
    const loginEarly = await insert({ action: 'login_failed', occurredAt: at(1) })
    const adminLate = await insert({ action: 'admin_setup', occurredAt: at(5) })
    const loginLate = await insert({ action: 'login_failed', occurredAt: at(4) })
    const adminEarly = await insert({ action: 'admin_setup', occurredAt: at(2) })
    const sort = [key('ACTION'), key('OCCURRED_AT', 'DESC')]

    expect(await sorted(sort)).toStrictEqual([adminLate, adminEarly, loginLate, loginEarly])
    expect(await sorted([key('ACTION', 'DESC'), key('OCCURRED_AT')])).toStrictEqual([
      loginEarly,
      loginLate,
      adminEarly,
      adminLate
    ])
    expect([...(await sorted(sort, 3)), ...(await sorted(sort, 3, 3))]).toStrictEqual(await sorted(sort))
  })

  it('breaks the ties left by every key by id, in the direction of the last key', async () => {
    const one = await insert({ occurredAt: at(1) })
    const two = await insert({ occurredAt: at(1) })

    expect(await sorted([key('ACTION', 'DESC'), key('OCCURRED_AT')])).toStrictEqual([one, two])
    expect(await sorted([key('ACTION'), key('OCCURRED_AT', 'DESC')])).toStrictEqual([two, one])
  })

  it.each([
    ['null', null],
    ['empty', []]
  ])('is newest first by id with a %s sort', async (_label, sort) => {
    const older = await insert({ occurredAt: at(9) })
    const newer = await insert({ occurredAt: at(1) })

    expect(await sorted(sort)).toStrictEqual([newer, older])
  })

  it('refuses a field named twice with BAD_USER_INPUT', async () => {
    const answer = await gql(service, authorization, EVENTS, { sort: [key('IP'), key('IP', 'DESC')] })

    expect(codesOf(answer)).toStrictEqual(['BAD_USER_INPUT'])
  })
})
