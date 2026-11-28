import { describe, expect, it } from 'vitest'

import { writeAuditEvent } from '../../src/audit/writeAuditEvent.mts'
import { createFakeDb } from '../support/fakeDb.mts'

describe('writeAuditEvent', () => {
  it('appends one row with the action, the entity, the caller and the detail as JSON text', async () => {
    const fake = createFakeDb()

    await writeAuditEvent(fake.db, {
      action: 'password_changed',
      entityType: 'admin',
      entityId: '1',
      client: { ip: '192.168.100.7', userAgent: 'curl/8.0' },
      detail: { endedSessions: 2, signedOut: false, reason: 'made up' }
    })

    expect(fake.queries).toEqual([
      {
        sql: 'insert into "qpanel"."audit_event" ("action", "entity_type", "entity_id", "ip", "user_agent", "detail") values ($1, $2, $3, $4, $5, $6)',
        parameters: [
          'password_changed',
          'admin',
          '1',
          '192.168.100.7',
          'curl/8.0',
          '{"endedSessions":2,"signedOut":false,"reason":"made up"}'
        ]
      }
    ])
  })

  it('writes an unknown caller as nulls, and an empty detail as an empty object', async () => {
    const fake = createFakeDb()

    await writeAuditEvent(fake.db, {
      action: 'email_change_refused',
      entityType: 'admin',
      entityId: '1',
      client: { ip: null, userAgent: null },
      detail: {}
    })

    expect(fake.queries[0]?.parameters).toEqual(['email_change_refused', 'admin', '1', null, null, '{}'])
  })

  it('lets a failing insert through: the caller decides whether the change survives it', async () => {
    const fake = createFakeDb({ fails: true })

    await expect(
      writeAuditEvent(fake.db, {
        action: 'password_changed',
        entityType: 'admin',
        entityId: '1',
        client: { ip: null, userAgent: null },
        detail: {}
      })
    ).rejects.toThrow('postgres is down')
  })
})
