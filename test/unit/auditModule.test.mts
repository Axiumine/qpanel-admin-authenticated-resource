import { afterEach, describe, expect, it } from 'vitest'

import { listAuditActions } from '../../src/modules/audit/resolvers.mts'
import { startTestApp, type TestApp } from '../support/app.mts'
import { TOKEN } from '../support/session.mts'
import { errorCodes } from '../support/vault.mts'

/**
 * The audit log reads over the real Koa and Apollo stack and a fake PostgreSQL: the SQL each filter sends, as parameters and never
 * as text, the order, the page, the total, what each row answers, and that nothing is ever written.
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

const OCCURRED = new Date('2026-11-28T10:00:00.123Z')

const ROW = {
  id: '42',
  occurred_at: OCCURRED,
  action: 'login_failed',
  entity_type: 'admin',
  entity_id: '1',
  ip: '203.0.113.7',
  user_agent: 'curl/8',
  detail: { reason: 'wrong_password', email: 'admin@example.test' }
}

const FIELDS = 'id occurredAt action entityType entityId ip userAgent detail'
const EXPECTED = {
  id: '42',
  occurredAt: '2026-11-28T10:00:00.123Z',
  action: 'login_failed',
  entityType: 'admin',
  entityId: '1',
  ip: '203.0.113.7',
  userAgent: 'curl/8',
  detail: { reason: 'wrong_password', email: 'admin@example.test' }
}

/** A fake that counts `total` rows and answers `rows` for the page. */
function database(rows: Record<string, unknown>[], total = '0') {
  return { rows: (sql: string) => (sql.includes('count(') ? [{ total }] : rows) }
}

/** The page's statement and the count's, whichever the stack sent first. */
function statements(app: TestApp) {
  const [items, count] = [...app.fakeDb.queries].sort((a) => (a.sql.includes('count(') ? 1 : -1))

  return { items, count }
}

const OPERATIONS: [string, string][] = [
  ['auditEvents', '{ auditEvents { total } }'],
  ['auditActions', '{ auditActions }']
]

describe('every operation of the audit module', () => {
  it.each(OPERATIONS)(
    '%s needs the session: without one it is refused before the body is read and nothing reaches PostgreSQL',
    async (_name, query) => {
      const app = await start()
      const response = await app.post({ query }, { authorization: `Bearer ${TOKEN.replace('access:', 'refresh:')}` })

      expect(response.status).toBe(498)
      expect(app.fakeDb.statements).toEqual([])
    }
  )

  it.each(OPERATIONS)('%s runs with the session', async (_name, query) => {
    const app = await start({ db: database([ROW]) })

    expect((await app.post({ query })).status).toBe(200)
  })
})

describe('auditEvents', () => {
  it('answers a page of rows and the total, with every field of a row as the table has it', async () => {
    const app = await start({ db: database([ROW], '7') })
    const response = await app.post({ query: `{ auditEvents { total items { ${FIELDS} } } }` })

    expect(response.json()).toStrictEqual({ data: { auditEvents: { total: 7, items: [EXPECTED] } } })
  })

  it('answers the columns a row has not as null, and its detail as an object', async () => {
    const row = { ...ROW, entity_type: null, entity_id: null, ip: null, user_agent: null, detail: {} }
    const app = await start({ db: database([row]) })
    const response = await app.post({ query: `{ auditEvents { items { ${FIELDS} } } }` })

    expect(response.json()).toStrictEqual({
      data: {
        auditEvents: { items: [{ ...EXPECTED, entityType: null, entityId: null, ip: null, userAgent: null, detail: {} }] }
      }
    })
  })

  it('answers the detail exactly as stored, nested values and keys of any shape included', async () => {
    const detail = { toKeyVersion: 3, rewrapped: 12, failed: 0, nested: { a_b: [1, 'two', null], rememberMe: true } }
    const app = await start({ db: database([{ ...ROW, detail }]) })
    const response = await app.post({ query: '{ auditEvents { items { detail } } }' })

    expect(response.json()).toStrictEqual({ data: { auditEvents: { items: [{ detail }] } } })
  })

  it('reads the whole log newest first when there is no filter: 50 rows from the first, no where clause', async () => {
    const app = await start({ db: database([]) })

    await app.post({ query: '{ auditEvents { total } }' })

    const { items, count } = statements(app)

    expect(items?.sql).toBe('select * from "qpanel"."audit_event" order by "id" desc limit $1 offset $2')
    expect(items?.parameters).toStrictEqual([50, 0])
    expect(count?.sql).toBe('select count(*) as "total" from "qpanel"."audit_event"')
    expect(count?.parameters).toStrictEqual([])
    expect(app.fakeDb.statements).toHaveLength(2)
  })

  it('answers an empty page and a total of 0 for a log with nothing in it', async () => {
    const app = await start({ db: database([], '0') })
    const response = await app.post({ query: '{ auditEvents { total items { id } } }' })

    expect(response.json()).toStrictEqual({ data: { auditEvents: { total: 0, items: [] } } })
  })

  it('takes the page asked for', async () => {
    const app = await start({ db: database([]) })

    await app.post({ query: '{ auditEvents(limit: 10, offset: 30) { total } }' })

    expect(statements(app).items?.parameters).toStrictEqual([10, 30])
  })

  it('takes the default limit for a null one: 50, and the offset still given', async () => {
    const app = await start({ db: database([]) })

    await app.post({ query: '{ auditEvents(limit: null, offset: 5) { total } }' })

    expect(statements(app).items?.parameters).toStrictEqual([50, 5])
  })

  it.each([
    ['a limit of 0', 'limit: 0'],
    ['a limit of 101', 'limit: 101'],
    ['a negative limit', 'limit: -1'],
    ['a negative offset', 'offset: -1']
  ])('answers BAD_USER_INPUT for %s, with no statement', async (_label, args) => {
    const app = await start({ db: database([]) })
    const response = await app.post({ query: `{ auditEvents(${args}) { total } }` })

    expect(errorCodes(response)).toStrictEqual(['BAD_USER_INPUT'])
    expect(app.fakeDb.statements).toStrictEqual([])
  })

  it('takes the largest page: 100', async () => {
    const app = await start({ db: database([]) })

    await app.post({ query: '{ auditEvents(limit: 100) { total } }' })

    expect(statements(app).items?.parameters).toStrictEqual([100, 0])
  })

  describe('the filter', () => {
    const FILTERED = `query ($filter: AuditEventFilter) { auditEvents(filter: $filter) { total } }`

    async function filtered(filter: Record<string, unknown> | null) {
      const app = await start({ db: database([]) })
      const response = await app.post({ query: FILTERED, variables: { filter } })

      return { app, response }
    }

    it('keeps the named actions with an IN list of parameters', async () => {
      const { app } = await filtered({ actions: ['login_failed', 'secret_revealed'] })
      const { items, count } = statements(app)

      expect(items?.sql).toBe(
        'select * from "qpanel"."audit_event" where "action" in ($1, $2) order by "id" desc limit $3 offset $4'
      )
      expect(items?.parameters).toStrictEqual(['login_failed', 'secret_revealed', 50, 0])
      expect(count?.sql).toBe('select count(*) as "total" from "qpanel"."audit_event" where "action" in ($1, $2)')
      expect(count?.parameters).toStrictEqual(['login_failed', 'secret_revealed'])
    })

    it('keeps one action with an IN list of one, and sends a repeated action once', async () => {
      const { app } = await filtered({ actions: ['admin_setup', 'admin_setup'] })

      expect(statements(app).count?.parameters).toStrictEqual(['admin_setup'])
      expect(statements(app).count?.sql).toContain('where "action" in ($1)')
    })

    it('matches the entity type and the entity id exactly', async () => {
      const { app } = await filtered({ entityType: ' secret ', entityId: ' 0190aaaa ' })
      const { items, count } = statements(app)

      expect(items?.sql).toBe(
        'select * from "qpanel"."audit_event" where "entity_type" = $1 and "entity_id" = $2 order by "id" desc limit $3 offset $4'
      )
      expect(items?.parameters).toStrictEqual(['secret', '0190aaaa', 50, 0])
      expect(count?.parameters).toStrictEqual(['secret', '0190aaaa'])
    })

    it('sends a text with wildcards as that text: nothing is a pattern here', async () => {
      const { app } = await filtered({ entityType: '100%_x\\', entityId: "' or 1=1 --" })

      expect(statements(app).items?.parameters).toStrictEqual(['100%_x\\', "' or 1=1 --", 50, 0])
      expect(statements(app).items?.sql).not.toMatch(/like|or 1=1/iu)
    })

    it('keeps from midnight UTC of the first day and before midnight UTC of the day after the last one', async () => {
      const { app } = await filtered({ from: '2026-11-01', to: '2026-11-28' })
      const { items, count } = statements(app)
      const bounds = [new Date('2026-11-01T00:00:00.000Z'), new Date('2026-11-29T00:00:00.000Z')]

      expect(items?.sql).toBe(
        'select * from "qpanel"."audit_event" where "occurred_at" >= $1 and "occurred_at" < $2 order by "id" desc limit $3 offset $4'
      )
      expect(items?.parameters).toStrictEqual([...bounds, 50, 0])
      expect(count?.parameters).toStrictEqual(bounds)
    })

    it('keeps from alone and to alone', async () => {
      const first = await filtered({ from: '2026-11-01' })

      expect(statements(first.app).count?.sql).toBe(
        'select count(*) as "total" from "qpanel"."audit_event" where "occurred_at" >= $1'
      )
      expect(statements(first.app).count?.parameters).toStrictEqual([new Date('2026-11-01T00:00:00.000Z')])

      await running?.stop()

      const second = await filtered({ to: '2026-11-28' })

      expect(statements(second.app).count?.sql).toBe(
        'select count(*) as "total" from "qpanel"."audit_event" where "occurred_at" < $1'
      )
      expect(statements(second.app).count?.parameters).toStrictEqual([new Date('2026-11-29T00:00:00.000Z')])
    })

    it('combines every condition with AND, in the order action, type, id, from, to', async () => {
      const { app } = await filtered({
        actions: ['login_failed'],
        entityType: 'admin',
        entityId: '1',
        from: '2026-11-01',
        to: '2026-11-28'
      })

      expect(statements(app).count?.sql).toBe(
        'select count(*) as "total" from "qpanel"."audit_event" where "action" in ($1) and "entity_type" = $2 and "entity_id" = $3 and "occurred_at" >= $4 and "occurred_at" < $5'
      )
    })

    it.each([
      ['null', null],
      ['an empty filter', {}],
      ['empty actions and blank texts', { actions: [], entityType: ' ', entityId: '', from: '', to: ' ' }]
    ])('adds no condition for %s', async (_label, filter) => {
      const { app } = await filtered(filter)

      expect(statements(app).count?.sql).toBe('select count(*) as "total" from "qpanel"."audit_event"')
    })

    it.each([
      ['an unknown action', { actions: ['nope'] }],
      ['an action in another case', { actions: ['Login_Failed'] }],
      ['a date that does not exist', { from: '2026-02-30' }],
      ['a malformed end', { to: 'yesterday' }],
      ['a start after the end', { from: '2026-11-29', to: '2026-11-28' }],
      ['an entity type over 64 characters', { entityType: 't'.repeat(65) }],
      ['an entity id over 128 characters', { entityId: 'i'.repeat(129) }]
    ])('answers BAD_USER_INPUT for %s, with no statement', async (_label, filter) => {
      const { app, response } = await filtered(filter)

      expect(errorCodes(response)).toStrictEqual(['BAD_USER_INPUT'])
      expect(app.fakeDb.statements).toStrictEqual([])
    })

    it('answers a filter written in the query, not only one passed as a variable', async () => {
      const app = await start({ db: database([]) })

      await app.post({ query: '{ auditEvents(filter: { actions: ["secret_revealed"], entityType: "secret" }) { total } }' })

      expect(statements(app).count?.parameters).toStrictEqual(['secret_revealed', 'secret'])
    })
  })

  it('writes nothing: every statement of a read is a select, and no transaction is opened', async () => {
    const app = await start({ db: database([ROW], '1') })

    await app.post({
      query: `{ auditEvents(filter: { actions: ["login_failed"], from: "2026-11-01" }, limit: 5, offset: 1) { total items { id } } }`
    })
    await app.post({ query: '{ auditActions }' })

    expect(app.fakeDb.statements.length).toBeGreaterThan(0)
    expect(app.fakeDb.statements.every((sql) => sql.startsWith('select '))).toBe(true)
    expect(app.fakeDb.transactions).toStrictEqual([])
  })

  it('answers a generic 500 when PostgreSQL fails, quoting nothing', async () => {
    const app = await start({ dbFails: true })
    const response = await app.post({ query: '{ auditEvents { total } }' })

    expect(errorCodes(response)).toStrictEqual(['INTERNAL_SERVER_ERROR'])
    expect(response.text).not.toMatch(/postgres is down|audit_event/u)
  })
})

describe('auditActions', () => {
  it('answers every action the log can be filtered by, sorted, with no statement', async () => {
    const app = await start()
    const response = await app.post({ query: '{ auditActions }' })

    expect(response.json()).toStrictEqual({
      data: {
        auditActions: [
          'admin_password_reset',
          'admin_setup',
          'email_change_refused',
          'email_change_requested',
          'email_changed',
          'login_failed',
          'login_succeeded',
          'master_key_rewrapped',
          'password_change_refused',
          'password_changed',
          'password_confirm_refused',
          'refresh_reuse_detected',
          'secret_created',
          'secret_removed',
          'secret_replaced',
          'secret_revealed',
          'ssh_knock_sent'
        ]
      }
    })
    expect(app.fakeDb.statements).toStrictEqual([])
  })

  it('answers a copy: whoever changes the list it got does not change the next one', () => {
    const first = listAuditActions()

    first.length = 0

    expect(listAuditActions()).toHaveLength(17)
  })
})
